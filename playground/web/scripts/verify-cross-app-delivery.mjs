import { chromium, expect } from "@playwright/test";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const playgroundUrl = process.env.LITTLEPRESS_CROSS_APP_PLAYGROUND_URL;
const customerUrl = process.env.LITTLEPRESS_CROSS_APP_CUSTOMER_URL;
const output = resolve(process.env.LITTLEPRESS_CROSS_APP_OUTPUT ?? "../../build/i-delivery/cross-app");
const customerActionLabel = process.env.LITTLEPRESS_CROSS_APP_CUSTOMER_ACTION_LABEL ?? "Escalate";
const playgroundActionLabel = process.env.LITTLEPRESS_CROSS_APP_PLAYGROUND_ACTION_LABEL ?? "Open boarding pass";
const customerExample = process.env.LITTLEPRESS_CROSS_APP_CUSTOMER_EXAMPLE;
const customerPython = process.env.LITTLEPRESS_CROSS_APP_CUSTOMER_PYTHON;
const customerSavedDir = process.env.LITTLEPRESS_CROSS_APP_CUSTOMER_SAVED_DIR;
const widths = [360, 720];
const studioToken = process.env.LITTLEPRESS_TOKEN?.trim();
const playgroundProofDir = resolve(process.env.LITTLEPRESS_CROSS_APP_PLAYGROUND_PROVENANCE ?? "../../build/playground-artifact-runtime");
const customerProofDir = process.env.LITTLEPRESS_CROSS_APP_CUSTOMER_PROVENANCE;

if (!playgroundUrl || !customerUrl || !customerProofDir || !customerExample || !customerPython || !customerSavedDir) {
  throw new Error(
    "Set LITTLEPRESS_CROSS_APP_PLAYGROUND_URL and LITTLEPRESS_CROSS_APP_CUSTOMER_URL " +
    "to artifact-installed apps backed by the same deterministic offline API fixture, and " +
    "LITTLEPRESS_CROSS_APP_CUSTOMER_PROVENANCE, CUSTOMER_EXAMPLE, CUSTOMER_PYTHON, and " +
    "CUSTOMER_SAVED_DIR (each with the LITTLEPRESS_CROSS_APP_ prefix) to the isolated customer acceptance installation.",
  );
}

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const pngSize = (bytes) => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });
const canonical = (value) => Array.isArray(value) ? value.map(canonical)
  : value !== null && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
const artifactHash = (value) => sha256(JSON.stringify(canonical(value)));

async function readInstallation(directory, webRoles) {
  const json = async (name) => JSON.parse(await readFile(resolve(directory, name), "utf8"));
  const [batch, python, web] = await Promise.all([
    json("validated-manifest.json"), json("python-provenance.json"), json("web-provenance.json"),
  ]);
  const manifestBytes = await readFile(batch.manifest.path);
  if (sha256(manifestBytes) !== batch.manifest.sha256) throw new Error("The recorded client manifest changed.");
  const manifest = JSON.parse(manifestBytes);
  if (manifest.source_clean !== true || manifest.source_commit !== batch.manifest.source_commit || !/^[0-9a-f]{40}$/.test(manifest.source_commit)) {
    throw new Error("The installation proof has a different source commit.");
  }
  const roles = ["foundation-wheel", "python-sdk-wheel", "typescript-contracts", "typescript-sdk", "renderer-web"];
  if (Object.keys(batch.artifacts).sort().join() !== [...roles].sort().join()) throw new Error("The installation proof must name all five client artifacts.");
  for (const role of roles) {
    const artifact = batch.artifacts[role];
    const original = manifest.artifacts.find((item) => item.role === role);
    const bytes = await readFile(artifact.path);
    if (original?.sha256 !== artifact.sha256 || original.size !== bytes.length || sha256(bytes) !== artifact.sha256) {
      throw new Error(`The ${role} installation proof does not match its manifest bytes.`);
    }
  }
  const lock = await readFile(web.lock_file.path);
  if (sha256(lock) !== web.lock_file.sha256) throw new Error("The installed Web lock changed.");
  for (const role of webRoles) {
    const installed = web.packages[role];
    const archive = await readFile(installed.archive);
    const integrity = `sha512-${createHash("sha512").update(archive).digest("base64")}`;
    const moduleFile = await realpath(installed.module_file);
    if (sha256(archive) !== batch.artifacts[role].sha256 || installed.sha256 !== batch.artifacts[role].sha256 ||
        installed.integrity !== integrity || !lock.includes(Buffer.from(integrity)) ||
        !moduleFile.includes("/node_modules/") || moduleFile.includes("/ui-foundation/surface/typescript/packages/")) {
      throw new Error(`${role} is not installed from the frozen delivery archive.`);
    }
  }
  for (const role of ["foundation-wheel", "python-sdk-wheel"]) {
    const installed = python[role];
    const origin = installed.direct_url;
    const moduleFile = await realpath(installed.module_file);
    if (origin?.dir_info?.editable || !origin?.url?.startsWith("file:") || !moduleFile.includes("/site-packages/") ||
        installed.version !== batch.artifacts[role].package.version ||
        sha256(await readFile(fileURLToPath(origin.url))) !== batch.artifacts[role].sha256) {
      throw new Error(`${role} is not imported from its delivery wheel.`);
    }
  }
  return { batch, python, web };
}

const installation = {
  playground: await readInstallation(playgroundProofDir, ["typescript-contracts", "renderer-web"]),
  customer: await readInstallation(resolve(customerProofDir), ["renderer-web"]),
};
if (installation.playground.batch.manifest.source_commit !== installation.customer.batch.manifest.source_commit ||
    installation.playground.batch.manifest.sha256 !== installation.customer.batch.manifest.sha256 ||
    Object.keys(installation.playground.batch.artifacts).some((role) =>
      installation.playground.batch.artifacts[role].sha256 !== installation.customer.batch.artifacts[role].sha256)) {
  throw new Error("Playground and customer installations are from different client batches.");
}

async function observeGenerationStreams(page) {
  await page.addInitScript(() => {
    const originalFetch = window.fetch.bind(window);
    window.__littlepressDeliveryStreams = {};
    window.fetch = async (...args) => {
      const response = await originalFetch(...args);
      const path = new URL(response.url, location.href).pathname;
      if (response.ok && /^\/api\/((widget|report)-runs|service\/(widget|report)-generations\/stream)$/.test(path)) {
        const captured = {};
        window.__littlepressDeliveryStreams[path] = captured;
        // Chromium may discard an SSE body after the app consumes it. Read a clone of the
        // same response; the app still receives the original, without another HTTP request.
        void response.clone().text().then(
          (text) => { captured.text = text; },
          (error) => { captured.error = String(error); },
        );
      }
      return response;
    };
  });
}

async function completedRun(page, button, pathname) {
  await page.evaluate((path) => { delete window.__littlepressDeliveryStreams[path]; }, pathname);
  const responsePromise = page.waitForResponse((response) =>
    new URL(response.url()).pathname === pathname && response.request().method() === "POST");
  await button.click();
  const response = await responsePromise;
  if (!response.ok()) throw new Error(`${pathname} returned HTTP ${response.status()}.`);
  await page.waitForFunction((path) => {
    const captured = window.__littlepressDeliveryStreams[path];
    return captured?.text !== undefined || captured?.error;
  }, pathname);
  const captured = await page.evaluate((path) => window.__littlepressDeliveryStreams[path], pathname);
  if (captured.error) throw new Error(captured.error);
  const events = captured.text.split(/\r?\n/)
    .filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6)));
  const terminal = events.at(-1);
  if (terminal?.event !== "completed") throw new Error(`${pathname} did not complete successfully.`);
  return { event: terminal, request: response.request().postDataJSON() };
}

async function reopenCompletedInCustomer(customer, kind, completed) {
  // Use the example's existing atomic store, then its normal list/detail UI. This is a real
  // completed relay result; no product import endpoint or browser response override is added.
  const saved = JSON.parse(execFileSync(customerPython, ["-c", `
import json, sys
from pathlib import Path
from store import JsonResultStore
value = json.load(sys.stdin)
event = value["event"]
result = event["artifact"] if value["kind"] == "widget" else {"report": event["report"], "answer": event["answer"]}
record = JsonResultStore(Path(value["directory"])).save(kind=value["kind"], run_id=event["run_id"], request=value["request"], result=result)
print(json.dumps({"saved_id": record.saved_id}))
`], {
    cwd: customerExample,
    input: JSON.stringify({ kind, ...completed, directory: customerSavedDir }),
    encoding: "utf8",
  }));
  await customer.reload();
  await customer.getByRole("heading", { name: `Saved ${kind}`, exact: true }).waitFor();
  await customer.getByRole("button", { name: `${kind} · ${completed.event.run_id}`, exact: true }).first().click();
  await customer.getByRole("heading", { name: `Saved ${kind}`, exact: true }).waitFor();
  const record = await customer.evaluate(async (savedId) => {
    const response = await fetch(`/api/saved/${savedId}`);
    if (!response.ok) throw new Error(`Saved result read returned HTTP ${response.status}.`);
    return response.json();
  }, saved.saved_id);
  const original = kind === "widget" ? completed.event.artifact : completed.event.report.body;
  const reopened = kind === "widget" ? record.result : record.result.report.body;
  const originalHash = artifactHash(original);
  if (originalHash !== artifactHash(reopened)) throw new Error("The reopened result changed its original artifact.");
  return { mode: "reopened_same_completed_result", saved_id: saved.saved_id, canonical_json_sha256: originalHash, customer_canonical_json_sha256: artifactHash(reopened) };
}

async function settledSurface(page, locator, width) {
  await locator.waitFor({ state: "visible" });
  await page.evaluate(() => document.fonts.ready);
  const previousStyle = await locator.getAttribute("style");
  const previousCanvas = await page.evaluate(() => {
    const previous = {
      html: document.documentElement.getAttribute("style"),
      body: document.body.getAttribute("style"),
    };
    // Rounded corners and fractional bottom pixels expose the host behind the surface.
    // Hide only that host paint while preserving layout, and use the same white canvas.
    document.documentElement.style.setProperty("background-color", "#ffffff", "important");
    document.body.style.setProperty("background-color", "#ffffff", "important");
    document.body.style.setProperty("visibility", "hidden", "important");
    return previous;
  });
  try {
    await locator.evaluate(async (surface, requestedWidth) => {
      surface.style.setProperty("visibility", "visible", "important");
      surface.style.setProperty("position", "fixed", "important");
      surface.style.setProperty("inset", "0 auto auto 0", "important");
      surface.style.setProperty("width", `${requestedWidth}px`, "important");
      surface.style.setProperty("max-width", "none", "important");
      surface.style.setProperty("background-color", "#ffffff", "important");
      surface.style.setProperty("z-index", "2147483647", "important");
      const images = [...surface.querySelectorAll("img")];
      await Promise.all(images.map((image) => image.complete ? image.decode().catch(() => undefined) : new Promise((done) => {
        image.addEventListener("load", done, { once: true });
        image.addEventListener("error", done, { once: true });
      })));
      for (const animation of surface.getAnimations({ subtree: true })) animation.finish();
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, width);
    return await locator.screenshot({ animations: "disabled", scale: "css" });
  } finally {
    await locator.evaluate((surface, style) => {
      if (style === null) surface.removeAttribute("style");
      else surface.setAttribute("style", style);
    }, previousStyle);
    await page.evaluate((previous) => {
      for (const [element, style] of [
        [document.documentElement, previous.html], [document.body, previous.body],
      ]) {
        if (style === null) element.removeAttribute("style");
        else element.setAttribute("style", style);
      }
    }, previousCanvas);
  }
}

async function differingPixels(page, left, right) {
  if (left.equals(right)) return 0;
  return page.evaluate(async ([leftBase64, rightBase64]) => {
    const decode = async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height);
    };
    const [a, b] = await Promise.all([decode(leftBase64), decode(rightBase64)]);
    if (a.width !== b.width || a.height !== b.height) return -1;
    let changed = 0;
    for (let index = 0; index < a.data.length; index += 4) {
      if (Math.max(
        Math.abs(a.data[index] - b.data[index]),
        Math.abs(a.data[index + 1] - b.data[index + 1]),
        Math.abs(a.data[index + 2] - b.data[index + 2]),
        Math.abs(a.data[index + 3] - b.data[index + 3]),
      ) > 2) changed += 1;
    }
    return changed;
  }, [left.toString("base64"), right.toString("base64")]);
}

async function compareSurface(page, customer, kind, width, customerSurface, playgroundSurface) {
  const customerPng = await settledSurface(customer, customerSurface, width);
  const playgroundPng = await settledSurface(page, playgroundSurface, width);
  const customerSize = pngSize(customerPng);
  const playgroundSize = pngSize(playgroundPng);
  const changed = await differingPixels(page, customerPng, playgroundPng);
  const customerFile = `${kind}-${width}-customer.png`;
  const playgroundFile = `${kind}-${width}-playground.png`;
  await Promise.all([
    writeFile(resolve(output, customerFile), customerPng),
    writeFile(resolve(output, playgroundFile), playgroundPng),
  ]);
  if (changed !== 0 || customerSize.width !== playgroundSize.width || customerSize.height !== playgroundSize.height) {
    throw new Error(
      `${kind} at ${width}px differs: customer ${customerSize.width}x${customerSize.height}, ` +
      `Playground ${playgroundSize.width}x${playgroundSize.height}, changed pixels ${changed}.`,
    );
  }
  return {
    width,
    pixel_dimensions: customerSize,
    differing_pixels: changed,
    customer: { file: customerFile, sha256: sha256(customerPng) },
    playground: { file: playgroundFile, sha256: sha256(playgroundPng) },
  };
}

await mkdir(output, { recursive: true });
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 12000 }, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "light" });
const playground = await context.newPage();
const customer = await context.newPage();
await Promise.all([observeGenerationStreams(playground), observeGenerationStreams(customer)]);
const actionRequests = { playground: 0, customer: 0 };
playground.on("request", (request) => {
  if (request.method() === "POST" && /\/api\/service\/widget-generations\/[^/]+\/actions$/.test(new URL(request.url()).pathname)) actionRequests.playground += 1;
});
customer.on("request", (request) => {
  if (request.method() === "POST" && /\/api\/saved\/[^/]+\/actions$/.test(new URL(request.url()).pathname)) actionRequests.customer += 1;
});

const evidence = {
  schema_version: 1,
  installation,
  configuration: {
    browser: "chromium",
    device_scale_factor: 1,
    reduced_motion: "reduce",
    pack: "neutral",
    mode: "light",
    layout: "flow",
    widths,
    viewport_css_px: { width: 1440, height: 12000 },
    surface_background: "#ffffff",
    capture_canvas: "white_with_host_hidden_and_surface_visible",
    stream_capture: "clone_of_actual_browser_fetch_response",
    pixel_channel_tolerance: 2,
    playground_url: playgroundUrl,
    customer_url: customerUrl,
  },
  widget: { comparisons: [], actions: {} },
  report: { comparisons: [] },
};

try {
  if (studioToken) {
    const unlock = await context.request.post(new URL("/api/studio/unlock", playgroundUrl).href, {
      data: { token: studioToken },
      maxRedirects: 0,
    });
    if (!unlock.ok()) throw new Error(`Studio rejected the supplied token (HTTP ${unlock.status()}).`);
  }
  await Promise.all([
    playground.goto(new URL(`/playground/flow/chat-widget`, playgroundUrl).href),
    customer.goto(customerUrl),
  ]);
  evidence.widget.customer_generated = await completedRun(customer,
    customer.getByRole("button", { name: "Generate Widget", exact: true }), "/api/widget-runs");
  await customer.getByRole("heading", { name: "Saved widget", exact: true }).waitFor();
  const customerActionResponse = customer.waitForResponse((response) =>
    response.request().method() === "POST" && /\/api\/saved\/[^/]+\/actions$/.test(new URL(response.url()).pathname));
  await customer.locator("article .a2ui-surface").getByRole("button", { name: customerActionLabel, exact: true }).click();
  const customerAction = await customerActionResponse;
  if (!customerAction.ok()) throw new Error(`Customer action failed with HTTP ${customerAction.status()}.`);
  if (new URL(customerAction.url()).pathname !== `/api/saved/${evidence.widget.customer_generated.event.saved_id}/actions`) {
    throw new Error("The customer action used a different saved result.");
  }
  const customerActionBody = await customerAction.json();

  await playground.getByRole("button", { name: "Flight status", exact: true }).click();
  const widgetTheme = playground.getByRole("combobox", { name: "Web theme" });
  if (await widgetTheme.count()) await widgetTheme.selectOption("neutral");
  evidence.widget.playground_completed = await completedRun(playground,
    playground.getByRole("button", { name: "Run", exact: true }), "/api/service/widget-generations/stream");
  await expect(playground.getByText("Complete", { exact: true }).first()).toBeVisible();
  await playground.getByRole("button", { name: "History", exact: true }).click();
  await playground.locator(".chat-history-list button").first().click();
  evidence.widget.display = await reopenCompletedInCustomer(customer, "widget", evidence.widget.playground_completed);
  const playgroundWidget = playground.locator(".chat-widget-host .a2ui-surface");
  const customerWidget = customer.locator("article .a2ui-surface");
  await Promise.all([playgroundWidget.waitFor(), customerWidget.waitFor()]);
  for (const width of widths) {
    evidence.widget.comparisons.push(
      await compareSurface(playground, customer, "widget", width, customerWidget, playgroundWidget),
    );
  }

  const playgroundActionResponse = playground.waitForResponse((response) =>
    response.request().method() === "POST" && /\/api\/service\/widget-generations\/[^/]+\/actions$/.test(new URL(response.url()).pathname),
  );
  await playgroundWidget.getByRole("button", { name: playgroundActionLabel, exact: true }).click();
  const playgroundAction = await playgroundActionResponse;
  if (!playgroundAction.ok()) throw new Error(`Playground action failed with HTTP ${playgroundAction.status()}.`);
  const actionRequest = playgroundAction.request().postDataJSON();
  const originalWidget = evidence.widget.playground_completed.event;
  if (new URL(playgroundAction.url()).pathname !== `/api/service/widget-generations/${originalWidget.run_id}/actions` ||
      actionRequest.request_id !== originalWidget.request_id || actionRequest.artifact_id !== originalWidget.artifact.artifact_id) {
    throw new Error("The reopened Playground history used a different request, run, or artifact.");
  }
  evidence.widget.display.playground_run_id = originalWidget.run_id;
  evidence.widget.display.playground_artifact_id = actionRequest.artifact_id;
  const playgroundActionBody = await playgroundAction.json();
  if (actionRequests.customer !== 1 || actionRequests.playground !== 1) {
    throw new Error(`Expected one real BFF action request per app, got ${JSON.stringify(actionRequests)}.`);
  }
  evidence.widget.actions = {
    request_counts: actionRequests,
    mode: "separate_real_generations_with_existing_registered_actions",
    customer: { action: "ticket.escalate", run_id: evidence.widget.customer_generated.event.run_id, status: customerAction.status(), body: customerActionBody },
    playground: { action: "flight.open_pass", run_id: evidence.widget.playground_completed.event.run_id, status: playgroundAction.status(), body: playgroundActionBody },
  };

  evidence.report.customer_completed = await completedRun(customer,
    customer.getByRole("button", { name: "Generate Report", exact: true }), "/api/report-runs");
  await customer.getByRole("heading", { name: "Saved report", exact: true }).waitFor();
  await playground.goto(new URL("/playground/flow/report", playgroundUrl).href);
  await playground.getByRole("button", { name: "Paste a request" }).click();
  await playground.getByRole("textbox", { name: "ReportRequest JSON", exact: true }).fill(
    await readFile(resolve(customerExample, "../report.json"), "utf8"));
  const reportTheme = playground.getByRole("combobox", { name: "Web theme" });
  if (await reportTheme.count()) await reportTheme.selectOption("neutral");
  evidence.report.playground_completed = await completedRun(playground,
    playground.getByRole("button", { name: "Generate", exact: true }), "/api/service/report-generations/stream");
  await expect(playground.locator(".report-generate-status")).toContainText("Done.");
  await playground.getByRole("button", { name: "History", exact: true }).click();
  await playground.locator(".chat-history-list button").first().click();
  evidence.report.display = await reopenCompletedInCustomer(customer, "report", evidence.report.playground_completed);
  const playgroundReport = playground.locator(".report-body .a2ui-surface");
  const customerReport = customer.locator("article .a2ui-surface");
  await Promise.all([playgroundReport.waitFor(), customerReport.waitFor()]);
  for (const width of widths) {
    evidence.report.comparisons.push(
      await compareSurface(playground, customer, "report", width, customerReport, playgroundReport),
    );
  }
  await writeFile(resolve(output, "evidence.json"), `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(`[cross-app] Widget and Report matched at ${widths.join(" and ")} CSS px.`);
  console.log(`[cross-app] Each real BFF handled one Widget action. Evidence: ${resolve(output, "evidence.json")}`);
} finally {
  await browser.close();
}
