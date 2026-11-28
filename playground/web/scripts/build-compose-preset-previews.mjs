// Build public preset PNGs using the exact runtime image being shipped, never a model call.
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { nativePreviewProfiles } from "../src/playground/nativePreviewApi.ts";
import { presetPreviewSurface, previewSurfaceHash } from "../src/playground/presetComposePreview.ts";
import { PLAYGROUND_SAMPLE_IMAGES } from "../src/playground/flow/widget/sampleImages.ts";

const [endpoint, target, rendererImage, sourceCommit] = process.argv.slice(2);
const url = new URL(endpoint);
if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.username || url.password || url.search || url.pathname !== "/") {
  throw new Error("Use the temporary build worker on loopback, without credentials or a path");
}
if (!/^sha256:[a-f0-9]{64}$/.test(rendererImage) || !/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error("Missing build provenance");
const raw = await fs.readFile(new URL("../public/presets/chat-widget/catalog.json", import.meta.url));
const catalog = JSON.parse(raw);
const images = {};
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
await fs.mkdir(target, { recursive: true });
if ((await fs.readdir(target)).length) throw new Error("Output directory must be empty");
// The sample photos a surface names, as the Playground service hands them to a live render
// (`sample_images` in playground/service/src/littlepress_playground/preview/native.py). Keep the
// limits in step with it. No preset reaches a limit today; if one does, the two may leave out
// different photos (they walk the surface in a different order), and the baked image could differ
// from a live render.
const photoFolder = new URL("../public/samples/images/", import.meta.url);
const photoName = /^[a-z0-9][a-z0-9-]{0,80}\.(?:webp|png|jpe?g)$/;
const MAX_PHOTOS = 16;
const MAX_PHOTO_BYTES = 1024 * 1024;
const MAX_REQUEST_BYTES = 2 * 1024 * 1024 - 16 * 1024;
async function samplePhotos(payload) {
  const found = {};
  let total = 0;
  let room = MAX_REQUEST_BYTES - JSON.stringify(payload).length - ',"images":{}'.length;
  const pending = [payload.surface];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) pending.push(...value);
    else if (value && typeof value === "object") pending.push(...Object.values(value));
    else if (typeof value === "string" && !(value in found) && value.startsWith(PLAYGROUND_SAMPLE_IMAGES)) {
      const name = value.slice(PLAYGROUND_SAMPLE_IMAGES.length);
      if (!photoName.test(name)) continue;
      const data = await fs.readFile(new URL(name, photoFolder)).catch(() => null);
      if (!data) continue;
      const encoded = data.toString("base64");
      const grows = JSON.stringify(value).length + encoded.length + 4;
      if (Object.keys(found).length >= MAX_PHOTOS || total + data.length > MAX_PHOTO_BYTES || grows > room) continue;
      total += data.length;
      room -= grows;
      found[value] = encoded;
    }
  }
  return found;
}

for (const entry of catalog.entries) {
  // The surface exactly as the page asks for it (photo addresses on the Playground's own copy),
  // rendered with the photos the service would attach, and keyed by its hash.
  const surface = presetPreviewSurface(entry);
  const surfaceHash = await previewSurfaceHash(surface);
  for (const profile of nativePreviewProfiles.compose) {
    const payload = { surface, device_profile: profile.requestProfile };
    const photos = await samplePhotos(payload);
    const response = await fetch(new URL("/render", url), {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(Object.keys(photos).length ? { ...payload, images: photos } : payload), signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`${entry.scenarioId}/${profile.id}: HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const diagnostics = JSON.parse(response.headers.get("X-LittlePress-Preview-Diagnostics") ?? "null");
    if (!response.headers.get("content-type")?.startsWith("image/png") || bytes.length < 24 || bytes.length > 24 * 1024 * 1024
      || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])) || bytes.toString("ascii",12,16) !== "IHDR"
      || bytes.readUInt32BE(16) !== profile.widthPx || bytes.readUInt32BE(20) !== profile.heightPx
      || Number(response.headers.get("X-LittlePress-Preview-Density")) !== profile.density
      || !Array.isArray(diagnostics) || diagnostics.length > 20 || diagnostics.some((item) => typeof item !== "string")) {
      throw new Error(`Invalid PNG or metadata: ${entry.scenarioId}/${profile.id}`);
    }
    const hash = sha(bytes);
    await fs.writeFile(path.join(target, `${hash}.png`), bytes);
    images[`${surfaceHash}:${profile.id}`] = {
      sha256: hash, width: profile.widthPx, height: profile.heightPx, density: profile.density, diagnostics,
    };
  }
}
const manifest = { version: 1, sourceCommit, rendererImage, catalogSha256: sha(raw), presets: catalog.entries.length, images };
await fs.writeFile(path.join(target, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Built ${catalog.entries.length} Compose presets / ${Object.keys(images).length} device images`);
