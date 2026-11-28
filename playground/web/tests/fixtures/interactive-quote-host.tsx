import React, { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { A2uiSurface } from "@littlepress/renderer-web/react";
import { readA2uiSurfaceState, readA2uiSurfaceStateFromMessages, readPointer, type A2uiMessage } from "@littlepress/renderer-web";
import "@littlepress/renderer-web/styles.css";
import artifact from "../../../../ui-foundation/surface/contracts/fixtures/renderer/interactive-quote.json";

const initial = readA2uiSurfaceState(artifact)!;
const discount = Object.values(initial.components).find(component => component.fieldId === "discount")!;
const optionsPath = (discount.options as { path: string }).path;
const originalOptions = readPointer(initial.dataModel, optionsPath);
const sourcePaths = new Set<string>();
function collect(value: unknown) {
  if (!value || typeof value !== "object") return;
  if ("path" in value && typeof value.path === "string") sourcePaths.add(value.path);
  for (const child of Object.values(value)) collect(child);
}
for (const component of Object.values(initial.components)) collect(component);
const pricePath = [...sourcePaths].find(path => readPointer(initial.dataModel, path) === 2900)!;

/** A synthetic Host uses the actual compiled artifact; there is no calculation in this page. */
function QuoteHost() {
  const [messages, setMessages] = useState<A2uiMessage[]>([]);
  const [status, setStatus] = useState("");
  const [second, setSecond] = useState(false);
  const [instance, setInstance] = useState(0);
  const revision = useRef(0);
  const surface = readA2uiSurfaceState(artifact, messages)!;
  const apply = (path: string, value: unknown) => setMessages(current => [...current, {
    version: "v1.0", updateDataModel: { surfaceId: initial.surfaceId!, path, value },
  }]);
  const priceResponse = (responseRevision: number, minor: number, delay: number) => {
    window.setTimeout(() => {
      if (responseRevision <= revision.current) { setStatus("已忽略旧版本"); return; }
      revision.current = responseRevision;
      apply(pricePath, minor);
      setStatus("单价已更新");
    }, delay);
  };
  return <main style={{ maxWidth: 860, margin: "24px auto", padding: 16 }}>
    <h1>报价交互示例</h1>
    <p>修改数量和折扣后即时查看报价。下方按钮模拟价格更新、请求失败和开始新报价。</p>
    <p><a href="/playground/flow/chat-widget">在 Playground 中查看报价预设</a></p>
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 24 }}>
      <button onClick={() => priceResponse(2, 3000, 100)}>更新单价至 30 元</button>
      <button onClick={() => priceResponse(1, 2800, 250)}>延迟返回旧单价</button>
      <button onClick={() => setStatus("价格刷新失败，保留当前报价与输入")}>模拟刷新失败</button>
      <button onClick={() => apply(optionsPath, (originalOptions as { value: string }[]).filter(option => option.value !== "9000"))}>撤回九折</button>
      <button onClick={() => apply(optionsPath, originalOptions)}>恢复折扣</button>
      <button onClick={() => setSecond(true)}>显示第二份报价</button>
      <button onClick={() => setInstance(current => current + 1)}>开始新报价</button>
    </div>
    <p role="status" aria-label="Host 状态">{status}</p>
    <section aria-label="第一份报价"><A2uiSurface key={instance} state={surface} /></section>
    {second ? <section aria-label="第二份报价"><A2uiSurface state={surface} /></section> : null}
  </main>;
}
const scalarRoot = readA2uiSurfaceStateFromMessages([{ version: "v1.0", createSurface: {
  surfaceId: "scalar-root", dataModel: { data: 3 },
  metadata: { extensions: { littlepress: { requiredCapabilities: ["local-calculation-v1"] } } },
  components: [{ id: "root", component: "lp.stat", label: "Scalar root", value: {
    call: "add", args: { left: { path: "/data" }, right: { path: "/data" } },
  } }],
} }]);
const exactRational = readA2uiSurfaceStateFromMessages([{ version: "v1.0", createSurface: {
  surfaceId: "exact-rational", dataModel: { data: { maximum: Number.MAX_SAFE_INTEGER, one: 1, three: 3 } },
  components: [
    { id: "root", component: "lp.stack", children: ["decimal", "fraction"] },
    { id: "decimal", component: "lp.stat", label: "Exact decimal", value: {
      call: "divide", args: { left: { path: "/data/maximum" }, right: 100 },
    } },
    { id: "fraction", component: "lp.stat", label: "Exact fraction", value: {
      call: "divide", args: { left: { path: "/data/one" }, right: { path: "/data/three" } },
    } },
  ],
} }]);
function AnnouncementVisibilityHost() {
  const [value, setValue] = useState(1);
  const [surface, setSurface] = useState(0);
  const calculated = (id: string, label: string) => ({ id, component: "lp.stat", label, value: {
    call: "multiply", args: { left: { path: "/data/value" }, right: { path: "/data/scale" } },
  } });
  const state = readA2uiSurfaceStateFromMessages([{ version: "v1.0", createSurface: {
    surfaceId: `announcement-visibility-${surface}`, dataModel: { data: { value, scale: 2 } },
    components: [
      { id: "root", component: "lp.stack", children: ["shown", "tabs"] },
      calculated("shown", "Shown total"),
      calculated("orphan", "Hidden total"),
      { id: "tabs", component: "lp.tabs", labels: ["Overview", "Details"], children: ["overview", "details"] },
      { id: "overview", component: "lp.text", text: "Visible only" },
      calculated("details", "Inactive total"),
    ],
  } }]);
  return <><button onClick={() => setValue(current => current + 1)}>Update calculated data</button>
    <button onClick={() => { setValue(10); setSurface(current => current + 1); }}>Replace calculation surface</button>
    <A2uiSurface state={state} /></>;
}
function CalculationFailureHost({ textOnly = false }: { textOnly?: boolean }) {
  const state = readA2uiSurfaceStateFromMessages([{ version: "v1.0", createSurface: {
    surfaceId: "calculation-failures", catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
    metadata: { extensions: { littlepress: { language: "zh-CN", requiredCapabilities: ["local-calculation-v1"] } } },
    dataModel: { data: { divisor: "2", numerator: 100, duration: 600000, period: 7, explicit: 150 } },
    components: [
      { id: "root", component: "lp.stack", children: ["input", "first", "second", "duration", "explicit"] },
      { id: "input", component: "lp.input-field", fieldId: "divisor", label: "除数", inputType: "text",
        validation: "integer", required: true, ...(textOnly ? { min: "1" } : {}),
        value: { path: "/data/divisor" }, valuePath: "/data/divisor" },
      ...["first", "second"].map(id => ({ id, component: textOnly ? "lp.text" : "lp.stat",
        ...(textOnly ? { role: "body", text: { call: "divide", args: {
          left: { path: "/data/numerator" }, right: { call: "parseInteger", args: { value: { path: "/data/divisor" } } },
        } } } : { label: id === "first" ? "总价" : "另一金额", value: { call: "divide", args: {
          left: { path: "/data/numerator" }, right: { call: "parseInteger", args: { value: { path: "/data/divisor" } } },
        } } }),
      })),
      { id: "duration", component: "lp.text", role: "body", text: { call: "formatDuration", args: {
        ms: { call: "divide", args: { left: { path: "/data/duration" }, right: { path: "/data/period" } } },
      } } },
      { id: "explicit", component: "lp.stat", label: "显式 catalog", value: { call: "roundMinor",
        catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", args: { value: { path: "/data/explicit" } } } },
    ],
  } }]);
  const [lastChange, setLastChange] = useState("");
  return <main style={{ maxWidth: 600, margin: "24px auto", padding: 16 }}>
    <A2uiSurface state={state} onInputChange={change => setLastChange(String(change.valid))} />
    <div aria-label="Input validity">{lastChange}</div>
  </main>;
}
const parameters = new URLSearchParams(location.search);
const importedState = parameters.has("scalar-root") ? scalarRoot : parameters.has("exact-rational") ? exactRational : null;
createRoot(document.getElementById("root")!).render(parameters.has("runtime-errors") || parameters.has("language-errors")
  ? <CalculationFailureHost textOnly={parameters.has("language-errors")} /> : parameters.has("announcement-visibility")
  ? <AnnouncementVisibilityHost /> : importedState ? <A2uiSurface state={importedState} /> : <QuoteHost />);
