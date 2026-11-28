declare const __LP_PROGRAM_MANIFEST_SHA256__: string;

export const assetBase = "/program-assets/";
export const runtime = { id: "aegis-quickjs-2d", version: "1.0.0", manifest_sha256: __LP_PROGRAM_MANIFEST_SHA256__ };
export const allowedRuntimeKeys = new Set(["manifest.json", "bootstrap.html", "bootstrap.js", "display.js", "worker.js"]);

export function bootstrapUrl(): string | undefined {
  // The SDK embeds verified installed assets by default. Explicit legacy URLs are validated there.
  return import.meta.env.VITE_LITTLEPRESS_PROGRAM_BOOTSTRAP_URL || undefined;
}

export async function readAsset(path: string, signal: AbortSignal, maxBytes: number): Promise<Uint8Array> {
  // Same-origin files from the Host's own build. A Host behind a sign-in answers only signed-in
  // browsers, so the request carries the session cookie; the program never sees this request.
  const response = await fetch(`${assetBase}${path}`, { signal, credentials: "same-origin" });
  if (!response.ok || Number(response.headers.get("content-length") ?? 0) > maxBytes) throw new Error("asset_read_failed");
  if (!response.body) throw new Error("asset_read_failed");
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
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  return bytes;
}
