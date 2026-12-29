import { useEffect, useMemo, useRef, useState } from "react";
import {
  readA2uiSurfaceState,
  rendererCatalogId,
  rendererCatalogVersion,
  rendererProtocolVersion,
} from "@littlepress/web";
import { A2uiSurface, type ActionOutcome, type A2uiActionHandler } from "@littlepress/web/react";

type RendererDeclaration = {
  id: string;
  version: string;
  protocol: "a2ui";
  protocol_version: string;
};

type SavedSummary = {
  saved_id: string;
  saved_at: string;
  kind: "widget" | "report";
  run_id: string;
};

type SavedRecord = SavedSummary & {
  request: Record<string, unknown>;
  result: Record<string, unknown>;
};

type RunState = "idle" | "waiting" | "partial" | "failed" | "cancel-requested" | "completed";

type RunKind = "widget" | "report" | "monitor";

const runLabels: Record<RunKind, string> = { widget: "Widget", report: "Report", monitor: "Live monitor" };

// A saved Widget can stream live data when the Host knows the device its data names.
function hasLiveSource(record: SavedRecord | null): boolean {
  const data = record?.kind === "widget" ? record.request.data : undefined;
  return typeof (data as { device_id?: unknown } | undefined)?.device_id === "string";
}

function liveFailure(error: { message?: string; details?: { code?: string }[] } | undefined): string {
  if (error?.details?.some((detail) => detail.code === "regenerate_required")) {
    return "This card cannot take the new data in place. Generate a new live monitor.";
  }
  return `Live updates stopped: ${error?.message ?? "the refresh failed."}`;
}

const renderer: RendererDeclaration = {
  id: rendererCatalogId,
  version: rendererCatalogVersion,
  protocol: "a2ui",
  protocol_version: rendererProtocolVersion,
};

async function errorMessage(response: Response): Promise<string> {
  const body = await response.json().catch(() => null) as { error?: { message?: string }; detail?: string } | null;
  return body?.error?.message ?? body?.detail ?? `Request failed with HTTP ${response.status}.`;
}

async function readEvents(
  response: Response,
  onEvent: (event: Record<string, unknown>) => Promise<void> | void,
): Promise<void> {
  if (!response.ok) throw new Error(await errorMessage(response));
  if (!response.body) throw new Error("The BFF response has no event stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    let boundary = buffer.indexOf("\n\n");
    while (boundary >= 0) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const data = frame.split("\n").find((line) => line.startsWith("data: "))?.slice(6);
      if (data) await onEvent(JSON.parse(data) as Record<string, unknown>);
      boundary = buffer.indexOf("\n\n");
    }
    if (done) return;
  }
}

export function App() {
  const [status, setStatus] = useState<RunState>("idle");
  const [message, setMessage] = useState("Checking the installed renderer against the service…");
  const [saved, setSaved] = useState<SavedSummary[]>([]);
  const [shown, setShown] = useState<SavedRecord | null>(null);
  const [simulateResponseLoss, setSimulateResponseLoss] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const liveController = useRef<AbortController | null>(null);
  const opening = useRef(0);
  const [liveMessage, setLiveMessage] = useState("");
  const [liveFor, setLiveFor] = useState<string | null>(null);

  useEffect(() => () => liveController.current?.abort(), []);

  const surface = useMemo(() => {
    if (!shown) return null;
    const candidate = shown.kind === "widget"
      ? shown.result
      : (shown.result.report as Record<string, unknown> | undefined)?.body;
    return readA2uiSurfaceState(candidate);
  }, [shown]);

  /** Opens a saved result; false when another one was chosen while it loaded. */
  async function refreshSaved(preferred?: string): Promise<boolean> {
    const turn = ++opening.current;
    const summaries = await fetch("/api/saved").then((response) => response.json()) as SavedSummary[];
    setSaved(summaries);
    const nextId = preferred ?? summaries[0]?.saved_id;
    if (nextId) {
      const record = await fetch(`/api/saved/${nextId}`).then((response) => response.json()) as SavedRecord;
      if (turn !== opening.current) return false;
      setShown(record);
    }
    return turn === opening.current;
  }

  useEffect(() => {
    void fetch("/api/bootstrap", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(renderer),
    }).then(async (response) => {
      if (!response.ok) throw new Error(await errorMessage(response));
      setMessage("Renderer and service catalog match.");
      await refreshSaved();
    }).catch((error: unknown) => setMessage(error instanceof Error ? error.message : String(error)));
  }, []);

  function stopLive(note = "") {
    liveController.current?.abort();
    liveController.current = null;
    setLiveFor(null);
    setLiveMessage(note);
  }

  async function startLive(savedId: string) {
    stopLive();
    const active = new AbortController();
    liveController.current = active;
    setLiveFor(savedId);
    setLiveMessage("Starting live updates…");
    let finished = false;
    let overdue: ReturnType<typeof setTimeout> | undefined;
    let limitMs = 30_000;
    // A proxy can hold a dead stream open, so silence also ends it.
    const expectReading = () => {
      clearTimeout(overdue);
      overdue = setTimeout(() => {
        if (liveController.current === active) stopLive("Live updates stopped: no new reading arrived.");
      }, limitMs);
    };
    expectReading();
    try {
      const response = await fetch(`/api/saved/${savedId}/live`, { signal: active.signal });
      await readEvents(response, (event) => {
        if (liveController.current !== active) return;
        if (event.event === "live") limitMs = Number(event.interval_seconds) * 3000 + 10_000;
        expectReading();
        if (event.event === "failed" || event.event === "ended") finished = true;
        if (event.event === "live") setLiveMessage(`Live: a new reading every ${String(event.interval_seconds)} s.`);
        if (event.event === "data") {
          const revision = Number(event.revision);
          const artifact = event.artifact as Record<string, unknown>;
          // Apply revisions in order; an older or repeated one is ignored.
          setShown((current) => current?.saved_id === savedId && revision > Number(current.result.revision ?? -1)
            ? { ...current, result: artifact }
            : current);
          setLiveMessage(`Live: revision ${revision}.`);
        }
        if (event.event === "failed") setLiveMessage(liveFailure(event.error as Parameters<typeof liveFailure>[0]));
        if (event.event === "ended") setLiveMessage(`Live updates paused after ${String(event.updates)} readings.`);
      });
      if (!finished && liveController.current === active) setLiveMessage("Live updates stopped: the connection closed.");
    } catch (error) {
      if (liveController.current === active && !active.signal.aborted) {
        setLiveMessage(`Live updates stopped: ${error instanceof Error ? error.message : String(error)}`);
      }
    } finally {
      clearTimeout(overdue);
      if (liveController.current === active) {
        liveController.current = null;
        setLiveFor(null);
      }
    }
  }

  async function run(kind: RunKind, scenario = "success") {
    controller.current?.abort();
    const active = new AbortController();
    controller.current = active;
    setStatus("waiting");
    setMessage(`Waiting for the ${kind} run…`);
    try {
      const response = await fetch(`/api/${kind}-runs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(kind === "report" ? { renderer, scenario } : renderer),
        signal: active.signal,
      });
      await readEvents(response, async (event) => {
        if (controller.current !== active) return;
        const eventName = String(event.event ?? "");
        if (eventName === "progress" || eventName === "surface") setStatus("partial");
        if (eventName === "failed") {
          setStatus("failed");
          setMessage(String((event.error as { message?: string } | undefined)?.message ?? "Generation failed."));
        }
        if (eventName === "cancelled") {
          setStatus("cancel-requested");
          setMessage("The service confirmed cancellation.");
        }
        if (eventName === "completed") {
          setStatus("completed");
          setMessage(`${runLabels[kind]} completed and was saved.`);
          const savedId = typeof event.saved_id === "string" ? event.saved_id : undefined;
          stopLive();
          const opened = await refreshSaved(savedId);
          if (opened && kind === "monitor" && savedId) void startLive(savedId);
        }
      });
    } catch (error) {
      if (controller.current !== active) return;
      if (active.signal.aborted) {
        setStatus("cancel-requested");
        setMessage("Cancellation was requested. The previous successful result stays open.");
      } else {
        setStatus("failed");
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } finally {
      if (controller.current === active) controller.current = null;
    }
  }

  function cancel() {
    setStatus("cancel-requested");
    setMessage("Cancellation requested…");
    controller.current?.abort();
  }

  // The renderer retains this render's Host and target for the whole invocation.
  const actionHandler: A2uiActionHandler = {
    canHandle(action) { return action.kind === "event"; },
    execute({ id, action }) {
      if (!shown || shown.kind !== "widget") return {
        status: "failed", code: "read_only", message: "Open a saved Widget to use this action.", retryable: false,
      };
      return sendSavedAction(shown.saved_id, {
        name: action.name, payload: action.payload, itemId: action.itemId,
        invocationId: id, simulateResponseLoss,
      });
    },
    canQuery() { return shown?.kind === "widget"; },
    async query({ id }) {
      if (!shown || shown.kind !== "widget") return { status: "unknown" };
      const response = await fetch(`/api/saved/${shown.saved_id}/actions/${id}`);
      if (!response.ok) return { status: "unknown" };
      const body = await response.json();
      return body.outcome;
    },
  };

  async function sendSavedAction(savedId: string, payload: Record<string, unknown>): Promise<ActionOutcome> {
    const response = await fetch(`/api/saved/${savedId}/actions`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    // Only these BFF responses are known to precede business execution.
    if ([404, 422].includes(response.status)) return {
      status: "failed", code: "action_refused", message: "The action was refused before execution. Reopen the Widget or check its parameters.", retryable: false,
    };
    if (!response.ok) return { status: "unknown" };
    const body = await response.json();
    return body.outcome;
  }

  return (
    <main>
      <header>
        <p>Python BFF + React</p>
        <h1>LittlePress customer integration</h1>
        <p>{message}</p>
        <output aria-label="Run status">{status}</output>
      </header>
      <nav aria-label="Generation controls">
        <button onClick={() => void run("widget")}>Generate Widget</button>
        <button onClick={() => void run("monitor")}>Generate live monitor</button>
        <button onClick={() => void run("report")}>Generate Report</button>
        <button onClick={() => void run("report", "missing_material")}>Show formal failure</button>
        <button
          onClick={cancel}
          disabled={status !== "waiting" && status !== "partial"}
        >Cancel current stream</button>
        <label><input type="checkbox" checked={simulateResponseLoss} onChange={event => setSimulateResponseLoss(event.target.checked)} />Simulate a lost action response</label>
      </nav>
      <section className="workspace">
        <aside>
          <h2>Saved results</h2>
          {saved.length === 0 ? <p>No completed runs yet.</p> : (
            <ul>{saved.map((entry) => (
              <li key={entry.saved_id}>
                <button onClick={() => { stopLive(); void refreshSaved(entry.saved_id); }}>{entry.kind} · {entry.run_id}</button>
              </li>
            ))}</ul>
          )}
        </aside>
        <article>
          <h2>{shown ? `Saved ${shown.kind}` : "Result"}</h2>
          {hasLiveSource(shown) && shown ? (
            <div className="live">
              {liveFor === shown.saved_id
                ? <button onClick={() => stopLive("Live updates stopped.")}>Stop live updates</button>
                : <button onClick={() => void startLive(shown.saved_id)}>Start live updates</button>}
              {liveMessage ? <p>{liveMessage}</p> : null}
            </div>
          ) : null}
          {surface ? (
            <A2uiSurface
              state={surface}
              layout="flow"
              mode="light"
              pack="neutral"
              actionHandler={actionHandler}
            />
          ) : <p>Complete a run or reopen a saved result.</p>}
        </article>
      </section>
    </main>
  );
}
