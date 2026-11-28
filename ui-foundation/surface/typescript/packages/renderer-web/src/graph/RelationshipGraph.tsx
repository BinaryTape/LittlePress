import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { prepareAegisArtifact } from "@littlepress/ui-foundation-contracts/aegis";
import { runtimeDocument, relationshipGraphRuntime } from "./program/assets.js";
import { isGraphMessage, sameGraphInstance, type GraphIdentity } from "./program/bridge.ts";
import { validateGraph, type RelationshipGraphData } from "./model.ts";

type PreparationOptions = Parameters<typeof prepareAegisArtifact>[0];
export type RelationshipGraphProgram = Pick<PreparationOptions, "artifact" | "policy" | "readSource">;
export type RelationshipGraphProps = {
  data: RelationshipGraphData;
  selectedId: string | null;
  onSelect: (id: string) => void;
  program: RelationshipGraphProgram;
  locale?: "en" | "zh";
  enabled?: boolean;
};
const buttonStyle = { minHeight: 44, padding: "8px 14px", borderRadius: 8, border: "1px solid #b8c4ba", background: "white", color: "#202523", font: "inherit", cursor: "pointer" };
type Prepared = Extract<Awaited<ReturnType<typeof prepareAegisArtifact>>, { status: "ready" }>;
function failureText(code: string, zh: boolean): string {
  const messages: Record<string, readonly [string, string]> = {
    disabled: ["This application has disabled the graph. Devices and connections remain available below.", "当前应用已禁用关系图。仍可查看下方设备和连接。"],
    runtime_not_allowed: ["This graph requires a runtime version that this application does not support.", "此关系图需要当前应用尚不支持的运行版本。"],
    unsupported_schema: ["This application cannot read this program format version.", "当前应用无法读取此版本的程序格式。"],
    unsupported_bridge: ["This application does not support the program's message version.", "当前应用不支持此程序的消息版本。"],
    missing_action: ["The program requires an action that this application has not allowed.", "此程序需要当前应用尚未允许的操作。"],
    missing_client_effect: ["The program requires a device capability that this application has not allowed.", "此程序需要当前应用尚未允许的设备能力。"],
    budget: ["The program exceeded its calculation or output limit.", "程序超过了计算或输出限制。"],
    invalid_scene: ["The program returned a layout that does not match the devices.", "程序返回的布局与设备不匹配。"],
    first_frame_timeout: ["The program did not draw its first frame within the allowed time.", "程序未能在允许的时间内绘出首帧。"],
    source_hash_mismatch: ["The program bytes do not match the expected version. Reload the source and retry.", "程序内容与预期版本不一致。请重新取得源码后重试。"],
    source_read_failed: ["The program source could not be loaded. Check the connection and retry.", "程序源码未能加载。请检查连接后重试。"],
    source_timeout: ["Loading the program source timed out. You can retry.", "加载程序源码超时，可以重试。"],
  };
  return messages[code]?.[zh ? 1 : 0] ?? (zh ? "程序无法继续运行，当前选择和其他输入不受影响。" : "The program cannot continue. Your selection and other inputs are preserved.");
}

function GraphInstance({ data, selectedId, onSelect, locale = "en", prepared, onRetry }: RelationshipGraphProps & { prepared: Prepared; onRetry: () => void }) {
  const iframe = useRef<HTMLIFrameElement>(null);
  const channel = useRef<{ identity: GraphIdentity; port: MessagePort; revision: number; initialized: boolean } | null>(null);
  const current = useRef({ selectedId, onSelect });
  const [status, setStatus] = useState<"loading" | "ready" | "failed">("loading");
  const [reason, setReason] = useState("");
  const instanceId = useMemo(() => crypto.randomUUID(), []);
  const zh = locale === "zh";
  useLayoutEffect(() => {
    current.current = { selectedId, onSelect };
    const connection = channel.current;
    if (connection) connection.port.postMessage({ ...connection.identity, kind: "state", state_revision: ++connection.revision, body: { selectedId } });
  }, [selectedId, onSelect]);
  useLayoutEffect(() => {
    const frame = iframe.current;
    if (!frame) return;
    let active = true;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    let connection: NonNullable<typeof channel.current> | null = null;
    let ready = false;
    let remaining = 10000;
    let runningSince: number | null = null;
    const pause = () => {
      clearTimeout(timeout);
      if (runningSince !== null) remaining = Math.max(0, remaining - (performance.now() - runningSince));
      runningSince = null;
    };
    const send = (kind: string, body?: unknown) => connection?.port.postMessage({ ...connection.identity, kind, state_revision: connection.revision, ...(body ? { body } : {}) });
    const close = () => { send("dispose"); connection?.port.close(); if (channel.current === connection) channel.current = null; };
    const fail = (code: string) => {
      if (!active) return;
      active = false;
      pause();
      close();
      setReason(code);
      setStatus("failed");
    };
    const arm = () => {
      pause();
      if (!document.hidden && !ready) { runningSince = performance.now(); timeout = setTimeout(() => fail("first_frame_timeout"), remaining); }
    };
    const visibility = () => {
      if (document.hidden) { pause(); send("suspend"); }
      else { arm(); send("resume", { selectedId: current.current.selectedId }); }
    };
    const connect = () => {
      if (!active || !frame.contentWindow) return;
      close();
      const transport = new MessageChannel();
      const identity: GraphIdentity = { bridge_version: 1, instance_id: instanceId, session_id: crypto.randomUUID(), execution_id: crypto.randomUUID() };
      const ownConnection = { identity, port: transport.port1, revision: 0, initialized: false };
      connection = ownConnection;
      channel.current = ownConnection;
      ready = false;
      remaining = 10000;
      runningSince = null;
      setStatus("loading");
      arm();
      transport.port1.onmessage = event => {
        const message = event.data;
        if (!active || connection !== ownConnection || !isGraphMessage(message) || !sameGraphInstance(message, identity)) return;
        if (message.kind === "connected" && !ownConnection.initialized) {
          ownConnection.initialized = true;
          send("initialize", { graph: data, selectedId: current.current.selectedId, locale, sourceText: prepared.sourceText });
          if (document.hidden) send("suspend");
        } else if (ownConnection.initialized && message.kind === "failed") {
          // Failure ends this execution even when a newer Host selection is already queued.
          fail(message.body.code);
        } else if (ownConnection.initialized && message.kind === "ready") {
          // First-frame readiness belongs to this execution, not its selection revision.
          ready = true;
          pause();
          setStatus("ready");
        } else if (ownConnection.initialized && message.state_revision === ownConnection.revision) {
          if (message.kind === "select" && data.nodes.some(node => node.id === message.body.id)) {
            // Retire this revision before calling the Host, even if it ignores the selection.
            ownConnection.revision++;
            send("state", { selectedId: current.current.selectedId });
            try { current.current.onSelect(message.body.id); } catch { fail("host_callback"); }
          }
        }
      };
      transport.port1.onmessageerror = () => fail("protocol");
      transport.port1.start();
      frame.contentWindow.postMessage({ ...identity, kind: "connected", state_revision: 0 }, "*", [transport.port2]);
    };
    const frameError = () => fail("frame_load");
    frame.addEventListener("load", connect);
    frame.addEventListener("error", frameError);
    document.addEventListener("visibilitychange", visibility);
    frame.srcdoc = runtimeDocument;
    return () => {
      active = false;
      clearTimeout(timeout);
      frame.removeEventListener("load", connect);
      frame.removeEventListener("error", frameError);
      document.removeEventListener("visibilitychange", visibility);
      close();
    };
  }, [data, locale, prepared, instanceId]);
  return <div data-relationship-graph-state={status} data-program-error={reason || undefined} style={{ border: "1px solid #d2dad3", borderRadius: 16, overflow: "hidden", background: "#fafbf9", color: "#202523" }}>
    {status === "loading" ? <p role="status" style={{ margin: 0, padding: 16 }}>{zh ? "正在加载关系图…" : "Loading relationship graph…"}</p> : null}
    {status === "failed" ? <div role="alert" style={{ padding: 20 }}>
      <p>{zh ? "关系图未能运行。当前选择和其他输入已保留，可以重试。" : "The graph could not run. Your selection and other inputs are preserved. You can retry."}</p>
      <p>{failureText(reason, zh)}</p>
      <button type="button" style={buttonStyle} onClick={onRetry}>{zh ? "重试关系图" : "Retry graph"}</button>
    </div> : <iframe ref={iframe} title={zh ? "可交互设备关系图" : "Interactive device relationship graph"} sandbox="allow-scripts" referrerPolicy="no-referrer"
      style={{ display: "block", border: 0, width: "100%", height: 510, visibility: status === "ready" ? "visible" : "hidden" }} />}
  </div>;
}

/** Admission precedes iframe creation. The installed runtime allowlist is independent of the artifact. */
function AdmittedGraph(props: RelationshipGraphProps) {
  const { program, enabled = true, locale = "en" } = props;
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<typeof prepareAegisArtifact>> | null>(null);
  const resultOwner = useRef<RelationshipGraphProgram | null>(null);
  const zh = locale === "zh";
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    const installed = relationshipGraphRuntime;
    void prepareAegisArtifact({
      ...program,
      policy: { ...program.policy, enabled: enabled && program.policy.enabled,
        runtimes: program.policy.runtimes.filter(runtime => runtime.id === installed.id && runtime.version === installed.version && runtime.manifest_sha256 === installed.manifest_sha256),
        registeredActions: [], clientEffects: [],
      }, signal: controller.signal,
    }).then(result => {
      if (controller.signal.aborted) return;
      resultOwner.current = program;
      if (result.status === "ready") {
        const { inputs, outputs } = result.artifact;
        const graph = inputs.graph;
        const selection = inputs.selectedDeviceId;
        const output = outputs.selectedDeviceId;
        if (Object.keys(inputs).length !== 2 || graph?.type !== "json" || graph.nullable || selection?.type !== "string" || !selection.nullable
          || Object.keys(outputs).length !== 1 || output?.type !== "string" || output.nullable) {
          setResult({ status: "failed", error: { code: "invalid_artifact" }, fallbackText: program.policy.fallbackText });
          return;
        }
      }
      setResult(result);
    });
    return () => controller.abort();
  }, [program, enabled, attempt]);
  const retry = () => { setResult(null); setAttempt(value => value + 1); };
  if (!result || resultOwner.current !== program) return <p role="status">{zh ? "正在检查关系图程序…" : "Checking relationship graph program…"}</p>;
  if (result.status === "ready" && enabled) return <GraphInstance key={attempt} {...props} prepared={result} onRetry={retry} />;
  const reason = result.status === "failed" ? result.error.code : result.status === "fallback" ? result.reason : "disabled";
  return <div data-relationship-graph-state={result.status === "failed" ? "failed" : "fallback"} data-program-error={reason} role={result.status === "failed" ? "alert" : "status"}>
    <p>{result.status === "ready" ? program.policy.fallbackText : result.fallbackText}</p>
    <p>{failureText(reason, zh)}</p>
    {result.status === "failed" ? <button style={buttonStyle} type="button" onClick={retry}>{zh ? "重试关系图" : "Retry graph"}</button> : null}
  </div>;
}

export function RelationshipGraph({ data, selectedId, onSelect, program, locale = "en", enabled = true }: RelationshipGraphProps) {
  const parsed = useMemo(() => validateGraph(data), [data]);
  const zh = locale === "zh";
  if (parsed.error || !parsed.graph) return <p role="alert">{zh ? "关系图数据不符合要求。请检查设备、名称和连接。" : "Invalid graph data. Check the devices, labels and connections."} ({parsed.error})</p>;
  const graph = parsed.graph;
  if (selectedId !== null && !graph.nodes.some(node => node.id === selectedId)) return <p role="alert">{zh ? "所选设备不在当前关系图中，请重新选择。" : "The selected device is not in this graph. Choose again."}</p>;
  const labels = new Map(graph.nodes.map(node => [node.id, node.label]));
  return <section aria-label={zh ? "设备关系图" : "Device relationship graph"}>
    <AdmittedGraph data={graph} selectedId={selectedId} onSelect={onSelect} program={program} locale={locale} enabled={enabled} />
    <details style={{ marginTop: 12 }} open={!enabled}>
      <summary style={{ minHeight: 44, cursor: "pointer", padding: "10px 0" }}>{zh ? "查看设备与连接" : "View devices and connections"}</summary>
      <ul>{graph.nodes.map(node => <li key={node.id} style={{ overflowWrap: "anywhere" }}>{node.label}{node.id === selectedId ? (zh ? "（已选择）" : " (selected)") : ""}</li>)}</ul>
      {graph.edges.length ? <ul>{graph.edges.map(edge => <li key={`${edge.from}/${edge.to}`} style={{ overflowWrap: "anywhere" }}>{labels.get(edge.from)} → {labels.get(edge.to)}</li>)}</ul> : <p>{zh ? "没有连接。" : "No connections."}</p>}
    </details>
  </section>;
}
