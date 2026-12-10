import { createAnswerAegisRenderer } from "@littlepress/aegis/react";
import type {
  A2uiActionHandler,
  ActionOutcome,
} from "@littlepress/web/react";

declare const __LP_UI_PROGRAM_MANIFEST_SHA256__: string;
declare const __LP_UI_PROGRAM_MANIFEST_210_SHA256__: string;
declare const __LP_UI_PROGRAM_MANIFEST_220_SHA256__: string;
declare const __LP_UI_PROGRAM_MANIFEST_230_SHA256__: string;

const UI_RUNTIME_ASSET_BASE = "/program-assets/aegis-quickjs-ui/";
const UI_RUNTIME_ID = "aegis-quickjs-ui";
const ALLOWED_UI_RUNTIME_KEYS = new Set([
  "manifest.json",
  "bootstrap.html",
  "bootstrap.js",
  "display.js",
  "worker.js",
  "scene3d.js",
]);

type RuntimePin = { id: string; version: string; manifest_sha256: string };

const runtimeAssetCache = new Map<string, Promise<Uint8Array>>();

function uiRuntimePins(): readonly RuntimePin[] {
  return [
    {
      id: UI_RUNTIME_ID,
      version: "2.0.0",
      manifest_sha256: __LP_UI_PROGRAM_MANIFEST_SHA256__,
    },
    {
      id: UI_RUNTIME_ID,
      version: "2.1.0",
      manifest_sha256: __LP_UI_PROGRAM_MANIFEST_210_SHA256__,
    },
    {
      id: UI_RUNTIME_ID,
      version: "2.2.0",
      manifest_sha256: __LP_UI_PROGRAM_MANIFEST_220_SHA256__,
    },
    {
      id: UI_RUNTIME_ID,
      version: "2.3.0",
      manifest_sha256: __LP_UI_PROGRAM_MANIFEST_230_SHA256__,
    },
  ];
}

async function fetchBoundedBytes(url: string, maxBytes: number, signal?: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(url, { credentials: "same-origin", signal });
  if (!response.ok || Number(response.headers.get("content-length") ?? 0) > maxBytes || !response.body) {
    throw new Error("asset_read_failed");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("asset_too_large");
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function loadUiRuntimeAsset(
  pin: RuntimePin,
  key: string,
  maxBytes: number,
): Promise<Uint8Array> {
  const matched = uiRuntimePins().find(
    (entry) =>
      entry.id === pin.id
      && entry.version === pin.version
      && entry.manifest_sha256 === pin.manifest_sha256,
  );
  if (!matched || !ALLOWED_UI_RUNTIME_KEYS.has(key)) {
    return Promise.reject(new Error("unknown_runtime"));
  }
  const cacheKey = `${matched.id}\0${matched.version}\0${matched.manifest_sha256}\0${key}`;
  let pending = runtimeAssetCache.get(cacheKey);
  if (!pending) {
    pending = fetchBoundedBytes(`${UI_RUNTIME_ASSET_BASE}${matched.version}/${key}`, maxBytes);
    runtimeAssetCache.set(cacheKey, pending);
    pending.catch(() => {
      if (runtimeAssetCache.get(cacheKey) === pending) runtimeAssetCache.delete(cacheKey);
    });
  }
  return pending.then((bytes) => {
    if (bytes.byteLength > maxBytes) throw new Error("runtime_asset_too_large");
    return bytes;
  });
}

function decodeBase64(encoded: string): Uint8Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function downloadExportedPng(image: { filename: string; mediaType: "image/png"; bytes: Uint8Array }): void {
  const blob = new Blob([image.bytes], { type: image.mediaType });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = image.filename;
    link.rel = "noopener";
    link.style.display = "none";
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
}

export function createPlaygroundAegisRenderer(
  scripts: Readonly<Record<string, string>>,
  ready: boolean,
  theme: "light" | "dark",
  locale: string,
  images: Readonly<Record<string, string>> = {},
) {
  const allowedImageKeys = Object.keys(images);
  return createAnswerAegisRenderer({
    ready,
    runtimes: uiRuntimePins(),
    readSource: async (key, { maxBytes }) => {
      const encoded = Object.prototype.hasOwnProperty.call(scripts, key) ? scripts[key] : undefined;
      if (!encoded || encoded.length > Math.ceil(maxBytes / 3) * 4) throw new Error("source_unavailable");
      const bytes = decodeBase64(encoded);
      if (bytes.byteLength > maxBytes) throw new Error("source_too_large");
      return bytes;
    },
    readRuntimeAsset: (pin, key, { maxBytes }) => loadUiRuntimeAsset(pin, key, maxBytes),
    allowedImageKeys,
    readImage: allowedImageKeys.length
      ? async (imageKey, { signal, maxBytes }) => {
        const assetPath = Object.prototype.hasOwnProperty.call(images, imageKey) ? images[imageKey] : undefined;
        if (!assetPath) return null;
        try {
          return await fetchBoundedBytes(assetPath, maxBytes, signal);
        } catch {
          return null;
        }
      }
      : undefined,
    saveImage: downloadExportedPng,
    environment: {
      theme, locale,
      reducedMotion: typeof window !== "undefined" && typeof window.matchMedia === "function"
        && window.matchMedia("(prefers-reduced-motion: reduce)").matches,
    },
  });
}

/** Local Host handler for Playground answer actions: records the confirmation without calling a model. */
export function createPlaygroundAnswerActionHandler(
  t: (english: string, chinese: string) => string,
  onConfirmed?: (name: string, payload: Record<string, unknown>) => void,
): A2uiActionHandler {
  return {
    canHandle(action) {
      return action.kind === "event" && action.name === "playground.confirm";
    },
    execute(invocation): ActionOutcome {
      const payload = invocation.action.payload;
      onConfirmed?.(invocation.action.name, payload);
      const summary = Object.entries(payload)
        .map(([key, value]) => `${key}=${typeof value === "string" ? value : JSON.stringify(value)}`)
        .join(", ");
      return {
        status: "succeeded",
        message: summary
          ? t(`Confirmed locally (${summary})`, `本地已确认（${summary}）`)
          : t("Confirmed locally", "本地已确认"),
      };
    },
  };
}
