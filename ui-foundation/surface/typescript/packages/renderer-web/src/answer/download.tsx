import { useRef, useState } from "react";
import type { A2uiComponent } from "../core/messages.ts";
import { resolveValue } from "../core/binding.ts";
import { isChineseLanguage, surfaceLanguage } from "../controls/fieldMessages.ts";
import { surfaceIsStreaming } from "../controls/actionDispatch.ts";
import { LucideIcon } from "../core/LucideIcon.tsx";
import type { ComponentRenderer, RenderContext, SaveFileHandler, SaveFileResult } from "../core/context.ts";
import { downloadFile, safeDownloadFilename, type DownloadError, type DownloadFormat } from "./downloadExport.ts";

/*
 * `LPDownload_Default`: a button that writes the value at its `/data/` path into a CSV or JSON
 * file in the browser and hands it to the Host's `saveFile`, or downloads it through a Blob
 * URL when the Host gives none. Nothing is fetched or stored on a server.
 */

type Status =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "saved"; name: string }
  | { kind: "error"; reason: DownloadError | "save_failed" };

const copy = {
  en: {
    saved: (name: string) => `Saved ${name}`,
    too_large: "This file is larger than 1 MB, so it can't be saved.",
    invalid_data: "This data can't be saved as a file.",
    save_failed: "The file couldn't be saved. Try again.",
  },
  zh: {
    saved: (name: string) => `已保存 ${name}`,
    too_large: "文件超过 1 MB，无法保存。",
    invalid_data: "这份数据无法保存为文件。",
    save_failed: "文件没有保存成功，请重试。",
  },
};

/**
 * The browser's own download: a Blob URL clicked through a temporary `<a download>`, revoked
 * once the click has been handled. The browser decides where the file goes, so this reports saved.
 */
export const saveWithBlobUrl: SaveFileHandler = (name, mime, bytes) => {
  const blob = new Blob([bytes], { type: mime });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // Revoke after the click has been dispatched, so the download keeps its bytes.
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  return "saved";
};

type Copy = (typeof copy)["en"];

/**
 * One button's saves: writes the file, hands it to `save`, and reports each step to
 * `onStatus`. A tap while a save is still open does nothing.
 */
export function createDownloadSession(onStatus: (status: Status) => void) {
  let busy = false;
  return {
    get busy() { return busy; },
    async tap(value: unknown, format: DownloadFormat, columns: readonly string[] | null, name: string,
      save: SaveFileHandler): Promise<void> {
      if (busy) return;
      const file = downloadFile(value, format, columns);
      if (!file.ok) {
        onStatus({ kind: "error", reason: file.error });
        return;
      }
      busy = true;
      onStatus({ kind: "saving" });
      try {
        const result: SaveFileResult | void = await save(name, file.mime, file.bytes);
        onStatus(result === "cancelled" ? { kind: "idle" } : { kind: "saved", name });
      } catch {
        onStatus({ kind: "error", reason: "save_failed" });
      } finally {
        busy = false;
      }
    },
  };
}

export type DownloadSession = ReturnType<typeof createDownloadSession>;
export type DownloadStatus = Status;

export function downloadCopy(chinese: boolean): Copy {
  return chinese ? copy.zh : copy.en;
}

/** The button and its messages for one state; `onTap` is left off while the answer streams. */
export function DownloadView({ label, format, status, streaming, text, onTap }: {
  label: string; format: DownloadFormat; status: Status; streaming: boolean; text: Copy; onTap: () => void;
}) {
  const saving = status.kind === "saving";
  const message = status.kind === "error" ? text[status.reason] : null;
  const announcement = status.kind === "saved" ? text.saved(status.name) : message ?? "";
  return (
    <div className="lp-download" data-download-state={status.kind}>
      <button
        type="button"
        className="lp-btn"
        data-format={format}
        disabled={streaming}
        aria-disabled={streaming || saving || undefined}
        aria-busy={saving || undefined}
        onClick={streaming ? undefined : onTap}
      >
        <LucideIcon name="download" size="sm" decorative />
        <span>{label}</span>
      </button>
      {message ? <p className="lp-field-error" aria-hidden="true">{message}</p> : null}
      <p className="lp-visually-hidden" role="status" aria-live="polite" aria-atomic="true">{announcement}</p>
    </div>
  );
}

/** What a download component asks for, read from its props. */
export function downloadProps(component: A2uiComponent) {
  const format: DownloadFormat = component.format === "json" ? "json" : "csv";
  const label = typeof component.label === "string" && component.label
    ? component.label : (format === "json" ? "Download JSON" : "Download CSV");
  const columns = Array.isArray(component.columns)
    ? component.columns.filter((entry): entry is string => typeof entry === "string") : null;
  return { format, label, columns, name: safeDownloadFilename(component.filename, format) };
}

function DownloadButton({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const session = useRef<DownloadSession | null>(null);
  session.current ??= createDownloadSession(setStatus);
  const { format, label, columns, name } = downloadProps(component);
  const streaming = surfaceIsStreaming(context.state);
  const onTap = () => {
    if (streaming) return;
    const value = resolveValue(component.data, context.binding, context.valueFunctions);
    void session.current!.tap(value, format, columns, name, context.saveFile ?? saveWithBlobUrl);
  };
  return (
    <DownloadView label={label} format={format} status={status} streaming={streaming}
      text={downloadCopy(isChineseLanguage(surfaceLanguage(context.state?.rendererHints)))} onTap={onTap} />
  );
}

export const renderDownload: ComponentRenderer = (component, context) =>
  <DownloadButton component={component} context={context} />;
