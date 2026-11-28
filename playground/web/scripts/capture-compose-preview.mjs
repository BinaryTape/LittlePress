import { chromium, expect } from "@playwright/test";
import { validateContract } from "@littlepress/ui-foundation-contracts/validation";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { execFileSync } from "node:child_process";

const { values } = parseArgs({ options: {
  input: { type: "string" }, output: { type: "string" },
  base: { type: "string", default: "http://127.0.0.1:5175" },
  api: { type: "string", default: "http://localhost:8200" },
  scenes: { type: "string" },
  renderer: { type: "string", default: "compose" },
  recompile: { type: "boolean", default: false },
  offline: { type: "boolean", default: false },
} });
if (!values.input || !values.output) throw new Error("Pass --input (saved real results directory) and --output (evidence directory).");
if (values.recompile) {
  throw new Error("--recompile is retired. Save a complete public SurfaceArtifact from the formal /v1 result and replay that artifact unchanged.");
}
const renderer = values.renderer;
if (!["compose", "swiftui"].includes(renderer)) throw new Error("Invalid renderer");
const label = renderer === "swiftui" ? "SwiftUI" : "Compose";
const output = resolve(values.output);
const selected = values.scenes?.split(",");
await mkdir(output, { recursive: true });
// Acceptance oracle: Google's published panel pixels; density is our Desktop preview setting.
const device = renderer === "swiftui" ? { id: "iphone-17-pro", width: 1206, height: 2622, density: 3 } : { id: "pixel-10-pro", width: 1280, height: 2856, density: 3 };
const widths = [device.width / device.density];
const records = [];
const evidenceKind = values.offline ? "offline-fixture-replay" : "saved-real-result-replay";
const cors = {
  "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type,Accept",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
};
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const escape = (value) => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const isRecord = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const textOr = (value, fallback) => typeof value === "string" && value.trim() ? value : fallback;

function savedArtifact(envelope, filename) {
  const result = isRecord(envelope.result) ? envelope.result : null;
  const candidates = [
    ["artifact", envelope.artifact],
    ["result.artifact", result?.artifact],
    ["result.surface_artifact", result?.surface_artifact],
  ].filter(([, value]) => isRecord(value));
  for (const [path, artifact] of candidates) {
    const issues = validateContract("SurfaceArtifact", artifact);
    if (issues.length === 0) return { artifact, path };
  }
  if (candidates.length === 0) {
    throw new Error(`${filename}: no complete SurfaceArtifact at artifact, result.artifact, or result.surface_artifact. Legacy A2UI/LPML can stay Web-readable, but cannot be sent to a native renderer.`);
  }
  const [path, artifact] = candidates[0];
  const issue = validateContract("SurfaceArtifact", artifact)[0];
  throw new Error(`${filename}: ${path} is not a complete valid SurfaceArtifact (${issue.path} ${issue.message}).`);
}

function savedPresentation(envelope, artifact, id) {
  const result = isRecord(envelope.result) ? envelope.result : null;
  const saved = [envelope.presentation, envelope.request, result?.presentation, result?.request].find(isRecord) ?? {};
  const create = isRecord(artifact.messages[0]?.createSurface) ? artifact.messages[0].createSurface : {};
  const extensions = isRecord(create.metadata) && isRecord(create.metadata.extensions)
    && isRecord(create.metadata.extensions.littlepress) ? create.metadata.extensions.littlepress : {};
  const model = isRecord(create.dataModel) && isRecord(create.dataModel.data) ? create.dataModel.data : null;
  const footprint = ["narrow", "medium", "wide"].includes(saved.footprint) ? saved.footprint
    : ["narrow", "medium", "wide"].includes(extensions.footprint) ? extensions.footprint : "medium";
  const state = ["loading", "success", "empty", "error", "approval"].includes(saved.state) ? saved.state
    : ["loading", "success", "empty", "error", "approval"].includes(extensions.widgetState) ? extensions.widgetState : "success";
  const presentation = {
    project_id: textOr(saved.project_id, "saved-artifact-replay"),
    question: textOr(saved.question, textOr(saved.intent, textOr(extensions.surfaceTitle, id))),
    answer: typeof saved.answer === "string" ? saved.answer : null,
    data: saved.data ?? model,
    instructions: typeof saved.instructions === "string" ? saved.instructions : null,
    allowed_actions: Array.isArray(saved.allowed_actions) ? saved.allowed_actions : [],
    required_actions: Array.isArray(saved.required_actions) ? saved.required_actions : [],
    footprint,
    state,
    style_ref: textOr(saved.style_ref, textOr(extensions.stylePack, "neutral")),
    locale: textOr(saved.locale, textOr(extensions.language, "en")),
    benchmark_id: typeof saved.benchmark_id === "string" ? saved.benchmark_id : id,
  };
  if (isRecord(saved.chrome)) presentation.chrome = saved.chrome;
  return presentation;
}

function publicCatalog(envelope, artifact, presentation, id) {
  const result = isRecord(envelope.result) ? envelope.result : null;
  const usage = isRecord(envelope.usage) ? envelope.usage
    : isRecord(result?.trace) && isRecord(result.trace.usage) ? result.trace.usage : {};
  const providerId = values.offline ? "deterministic" : textOr(usage.provider, "saved_artifact");
  const model = values.offline ? null : typeof usage.model === "string" ? usage.model : null;
  const title = textOr(envelope.title, textOr(presentation.question, id));
  return {
    version: 1,
    providerId,
    model: model ?? "saved-artifact",
    generatedAt: "1970-01-01T00:00:00.000Z",
    scenarios: [{ id, title, category: "saved-artifact", description: title, prompt: presentation.question, request: presentation }],
    entries: [{
      id: `saved-${id}`,
      scenarioId: id,
      title,
      userMessage: presentation.question,
      createdAt: "1970-01-01T00:00:00.000Z",
      providerId,
      model,
      footprint: presentation.footprint,
      styleRef: presentation.style_ref,
      presentation,
      artifact,
      timing: { observedTotalMs: null },
    }],
  };
}

// LITTLEPRESS_TOKEN: the studio token of the Playground service behind --base, if it asks for one.
const studioToken = process.env.LITTLEPRESS_TOKEN?.trim();

const browser = await chromium.launch({ headless: true });
try {
  for (const filename of (await readdir(values.input)).filter((name) => name.endsWith(".json")).sort()) {
    const raw = await readFile(resolve(values.input, filename));
    const envelope = JSON.parse(raw);
    const id = envelope.scenario_id ?? filename.replace(/\.json$/, "");
    if (selected && !selected.includes(id)) continue;
    const { artifact, path: artifactPath } = savedArtifact(envelope, filename);
    const presentation = savedPresentation(envelope, artifact, id);
    const catalog = publicCatalog(envelope, artifact, presentation, id);
    const context = await browser.newContext({ viewport: { width: 1440, height: 1100 }, deviceScaleFactor: device.density });
    const page = await context.newPage();
    const errors = [];
    const generationRequests = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // The page opens one public saved preset. Only actual native preview requests reach
    // the local service; generation endpoints are blocked and treated as a script bug.
    await page.route("**/*", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname.startsWith("/api/preview/")) return route.continue();
      if (pathname.includes("/widget-generations")) {
        generationRequests.push(`${route.request().method()} ${pathname}`);
        return route.abort("blockedbyclient");
      }
      const json = (body) => route.fulfill({ status: 200, headers: { ...cors, "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (pathname === "/presets/chat-widget/catalog.json") return json(catalog);
      if (pathname === "/api/service/models") return json({ engine: "offline", models: [], defaults: { widget: null, report: null } });
      if (pathname === "/api/internal/diagnostics/capabilities") return json({ enabled: false });
      return route.continue();
    });
    try {
      if (studioToken) {
        const unlock = await context.request.post(new URL("/api/studio/unlock", values.base).href, {
          data: { token: studioToken },
          maxRedirects: 0,
        });
        if (!unlock.ok()) throw new Error(`Studio rejected the supplied token (HTTP ${unlock.status()}).`);
      }
      await page.goto(`${values.base}/playground/flow/chat-widget`);
      const web = page.locator(".chat-widget-host .a2ui-surface");
      await expect(web).toBeVisible();
      if (generationRequests.length) throw new Error(`Saved artifact replay attempted generation: ${generationRequests.join(", ")}`);
      for (const width of widths) {
        const stem = `${id}-${device.id}`;
        const host = page.locator(".chat-widget-host");
        const originalStyle = await host.getAttribute("style");
        // Isolate the capture viewport so the fixed composer cannot cover the evidence.
        await host.evaluate((element, { width, height }) => {
          Object.assign(element.style, { position: "fixed", left: "0", top: "0", zIndex: "10000",
            width: `${width}px`, maxWidth: `${width}px`, height: `${height}px`,
            boxSizing: "border-box", padding: "0", border: "0", margin: "0", overflow: "hidden", background: "white" });
        }, { width, height: device.height / device.density });
        await expect(web.locator(".a2ui-unsupported")).toHaveCount(0);
        const webOverset = await web.evaluate((element, height) => element.scrollHeight > height, device.height / device.density);
        // Browser clips use whole CSS pixels: retain one extra right-edge pixel, never rescale.
        const webBytes = await page.screenshot({ path: resolve(output, `${stem}-web.png`),
          clip: { x: 0, y: 0, width: Math.ceil(width), height: device.height / device.density } });
        if (webBytes.readUInt32BE(16) !== Math.ceil(width) * device.density || webBytes.readUInt32BE(20) !== device.height) throw new Error("Web capture has incorrect pixel dimensions");
        await host.evaluate((element, style) => style === null ? element.removeAttribute("style") : element.setAttribute("style", style), originalStyle);
        const responsePromise = page.waitForResponse((response) =>
          response.url().endsWith(`/api/preview/${renderer}/render`) && response.request().method() === "POST"
          && response.request().postDataJSON().device_profile === device.id, { timeout: 30_000 });
        const started = performance.now();
        await page.getByRole("button", { name: label, exact: true }).click();
        const response = await responsePromise;
        if (!response.ok()) throw new Error(`${label} ${response.status()}: ${(await response.text()).slice(0, 1000)}`);
        const diagnostics = JSON.parse(response.headers()["x-littlepress-preview-diagnostics"] ?? "[]");
        const image = page.locator(".compose-preview-image img");
        await expect(image).toBeVisible();
        await expect.poll(() => image.evaluate((node) => node.naturalWidth)).toBe(device.width);
        await expect.poll(() => image.evaluate((node) => node.naturalHeight)).toBe(device.height);
        // Chromium may evict the intercepted response body; capture the actual displayed Blob.
        const bytes = Buffer.from(await image.evaluate(async (node) => Array.from(new Uint8Array(await (await fetch(node.src)).arrayBuffer()))));
        if (bytes.length < 24 || bytes.toString("ascii", 1, 4) !== "PNG") throw new Error("Displayed Compose image is not a PNG");
        const elapsedMs = performance.now() - started;
        await page.screenshot({path: resolve(output, `${stem}-${renderer}-playground.png`)});
        await writeFile(resolve(output, `${stem}-${renderer}.png`), bytes);
        if (renderer === "swiftui" && id === "flight-status") {
          execFileSync(resolve(import.meta.dirname, "../../swiftui-preview/build/check-flight-snapshot"),
            [resolve(output, `${stem}-${renderer}.png`)], { stdio: "inherit" });
        }
        await page.locator(".compose-preview").screenshot({ path: resolve(output, `${stem}-playground.png`) });
        if (id === "flight-status") {
          await page.locator(".compose-preview-toolbar").scrollIntoViewIfNeeded();
          await page.screenshot({ path: resolve(output, "playground-desktop.png") });
          await page.setViewportSize({ width: 390, height: 844 });
          await page.locator(".compose-preview-toolbar").scrollIntoViewIfNeeded();
          await expect.poll(() => page.evaluate(() => document.body.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
          await page.screenshot({ path: resolve(output, "playground-mobile.png") });
          await page.setViewportSize({ width: 1440, height: 1100 });
        }
        if (generationRequests.length) throw new Error(`Saved artifact replay attempted generation: ${generationRequests.join(", ")}`);
        records.push({ scene: id, evidence_kind: evidenceKind, device_profile: device.id, width_dp: width, density: device.density, pixel_width: device.width, pixel_height: device.height, source_file: filename, source_sha256: hash(raw),
          artifact_path: artifactPath, artifact_sha256: hash(JSON.stringify(artifact)), recompiled: false,
          authoring_sha256: null, a2ui_sha256: hash(JSON.stringify(artifact.messages)),
          surface_id: artifact.surface_id,
          components: [...new Set(artifact.messages.flatMap((message) => (message.createSurface ?? message.updateComponents)?.components ?? []).map((component) => component.component))].sort(),
          web_sha256: hash(webBytes), web_pixel_width: webBytes.readUInt32BE(16), native_sha256: hash(bytes), [renderer + "_sha256"]: hash(bytes), web_overset: webOverset, diagnostics, browser_to_png_ms: Math.round(elapsedMs), page_errors: [...errors],
          generation_requests: [...generationRequests],
          web: `${stem}-web.png`, native: `${stem}-${renderer}.png`, [renderer]: `${stem}-${renderer}.png`, playground: `${stem}-playground.png` });
        console.log(`${stem}: ${Math.round(elapsedMs)}ms, ${diagnostics.length} diagnostics`);
        await page.getByRole("button", { name: "Web", exact: true }).click();
      }
    } finally {
      await context.close();
      await writeFile(resolve(output, "results.json"), JSON.stringify({ mode: evidenceKind, renderer, new_model_calls: 0, records }, null, 2));
    }
  }
} finally {
  await browser.close();
}
const sections = records.map((record) => `<section><h2>${escape(record.scene)} <small>${renderer === "swiftui" ? "iPhone canvas · Mac Catalyst" : "Pixel 10 Pro"} · ${device.width} × ${device.height} px</small></h2><div class="pair"><figure><figcaption>Web · ${record.web_pixel_width} × ${record.pixel_height} px</figcaption><img loading="lazy" src="${escape(record.web)}" style="width:${record.web_pixel_width / record.density}px"></figure><figure><figcaption>${renderer === "swiftui" ? "SwiftUI Mac Catalyst" : "Compose Desktop"}</figcaption><img loading="lazy" src="${escape(record.native)}" style="width:${record.width_dp}px"></figure></div>${record.diagnostics.length ? `<pre>${escape(record.diagnostics.join("\n"))}</pre>` : ""}</section>`).join("\n");
const provenance = values.offline ? "Offline deterministic fixtures. Not model-generated evidence." : "Saved public artifacts. No new model calls.";
await writeFile(resolve(output, "gallery.html"), `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>LittlePress ${label} parity</title>
<style>*{box-sizing:border-box}body{margin:0;color:#202020;font:15px/1.5 system-ui;background:#fff}header,section{padding:24px max(24px,calc((100% - 1000px)/2));border-bottom:1px solid #e8e8e8}h1{font-size:26px}h2{font-size:18px}small,figcaption{color:#666;font-size:13px;font-weight:400}.pair{display:flex;align-items:flex-start;gap:32px;flex-wrap:wrap}figure{margin:0;max-width:100%}figcaption{margin-bottom:12px}img{display:block;max-width:100%;height:auto}pre{white-space:pre-wrap;color:#9e3434}</style>
<header><h1>Web / ${label}</h1><p>${provenance} Saved complete SurfaceArtifact unchanged.
Both renderers consume the same artifact. Native: ${device.width} × ${device.height} px. Web clip rounds to whole CSS pixels. Neither PNG is rescaled.
${renderer === "swiftui" ? "Mac Catalyst uses iPad idiom. Output scale 3 does not prove native 3x rasterization or iPhone rendering." : "Desktop density 3 is a preview setting, not a measured Android default."} Read-only preview; screenshots do not prove native interaction or accessibility.</p></header>${sections}</html>`);
if (records.some((record) => record.diagnostics.length || record.page_errors.length || record.web_overset)) process.exitCode = 1;
