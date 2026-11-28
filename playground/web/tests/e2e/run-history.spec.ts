import { test, expect, type Locator, type Page } from "@playwright/test";
import { readFile, mkdir } from "node:fs/promises";
import { readRuns, writeRuns, type SavedRun } from "./localRunHistory";
import { openWidgetPreset, reportPresetPath } from "./openPreset";

const widgets = JSON.parse(await readFile(new URL("../../public/presets/chat-widget/catalog.json", import.meta.url), "utf8"));
const reports = JSON.parse(await readFile(new URL("../../public/presets/report/catalog.json", import.meta.url), "utf8"));
const report = reports.entries.find((entry: any) => entry.scenarioId === "marketing-profit-conflict").result;
// Generated reports get their own title, so the page's default preset cannot pass for one.
const generatedTitle = `Generated: ${report.document.title}`;
const generatedDocument = { ...report.document, title: generatedTitle };
const widgetSource = widgets.entries[0].artifact;
const shots = "../../build/generation-history";
const restoredNote = "Restored from history. Generate again to use business actions.";
test.use({ reducedMotion: "reduce" });

type Kind = "report" | "widget";
const pagePath = (kind: Kind) => `/playground/flow/${kind === "report" ? "report" : "chat-widget"}`;
/** The heading of the empty start each page opens on. */
const emptyHeading = (kind: Kind) => kind === "report" ? "What should the report answer?" : "What should the agent help with?";
/** Answers generation offline; history is the page's own, in this browser. */
async function setup(page: Page) {
  await page.route("**/api/service/models", (route) => route.fulfill({ json: { engine: "offline", models: [], defaults: { widget: null, report: null } } }));
  let usageCalls = 0;
  await page.route("**/api/service/**/usage", (route) => {
    usageCalls += 1;
    return route.fulfill({ json: { provider: null, model: null, input_tokens: 0, output_tokens: 0, model_calls: 0, estimated_cost_usd: 0 } });
  });
  let generations = 0;
  await page.route("**/api/service/*-generations/stream", async (route) => {
    generations += 1;
    const request = route.request().postDataJSON();
    const runId = `run_${Date.now()}_${generations}`;
    const base = { contract_version: request.contract_version, request_id: request.request_id, run_id: runId, stage: "complete" };
    const artifact = { contract_version: request.contract_version, request_id: request.request_id, run_id: runId, artifact_id: `artifact_${runId}`, revision: 0, surface_id: widgetSource.messages[0].createSurface.surfaceId, protocol: widgetSource.protocol, catalog: widgetSource.catalog, messages: widgetSource.messages, source: { id: "littlepress", version: "test" } };
    const completed = route.request().url().includes("report-generations") ? { report: generatedDocument, answer: report.answer } : { artifact };
    const events = [{ ...base, event: "started", sequence: 0 }, { ...base, event: "completed", sequence: 1, ...completed }];
    await route.fulfill({ contentType: "text/event-stream", body: events.map((event) => `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`).join("") });
  });
  return { generations: () => generations, usageCalls: () => usageCalls };
}

async function generate(page: Page, kind: Kind) {
  // Both pages open empty; the run starts from the first preset, opened as a reader would.
  if (kind === "report") await page.goto(reportPresetPath());
  else {
    await page.goto(pagePath(kind));
    await openWidgetPreset(page);
  }
  const run = page.getByRole("button", { name: kind === "report" ? "Generate" : "Run", exact: true });
  // Wait for the model check; clicking earlier can scroll the page and fold the Report composer,
  // which hides the button.
  await expect(run).toBeEnabled();
  const folded = page.locator(".report-composer-folded");
  if (await folded.isVisible()) await folded.click();
  await run.click();
  if (kind === "report") await expect(page.locator(".report-generate-status")).toContainText("Done.");
  else await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.locator(".chat-history-entry")).toHaveCount(1);
}

const offlineUsage = { provider: null, model: null, input_tokens: 0, output_tokens: 0, reasoning_tokens: null, estimated_cost_usd: 0, model_calls: 0 };

/** A saved run of either kind, as if generated earlier. */
function savedRun(kind: Kind, id: string, title: string, createdAt = new Date().toISOString(), extra: Partial<SavedRun> = {}): SavedRun {
  const requestId = `req_${id}`;
  const shared = { run_id: id, title, created_at: createdAt, completed_at: createdAt, model: null, engine: "offline" as const, usage: offlineUsage };
  if (kind === "report") {
    return { ...shared, product: "report",
      requestText: JSON.stringify({ contract_version: "littlepress.v1", request_id: requestId, question: title, locale: "en" }),
      artifact: { report: { ...report.document, title }, answer: report.answer }, ...extra };
  }
  const preset = widgets.entries[0].presentation;
  const request = { contract_version: "littlepress.v1", request_id: requestId, question: title, answer: preset.answer ?? null, data: preset.data ?? null, instructions: null, actions: { allowed: [], required: [] }, locale: "en", footprint: "medium", state: "success" };
  const artifact = { contract_version: "littlepress.v1", request_id: requestId, run_id: id, artifact_id: `artifact_${id}`, revision: 0, surface_id: widgetSource.messages[0].createSurface.surfaceId, protocol: widgetSource.protocol, catalog: widgetSource.catalog, messages: widgetSource.messages, source: { id: "littlepress", version: "test" } };
  return { ...shared, product: "widget", requestText: JSON.stringify(request), artifact, ...extra };
}

/** Opens `path` with `runs` already saved for its page. */
async function openWithRuns(page: Page, kind: Kind, runs: SavedRun[], path = pagePath(kind)) {
  await page.goto(path);
  await writeRuns(page, kind, runs);
  await page.reload();
}

async function dragHistoryRow(page: Page, row: Locator, dx = -70) {
  const box = (await row.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + dx, box.y + 20, { steps: 8 });
  await page.mouse.up();
}

test("Aegis games leave Widget history in its own page", async ({ page }) => {
  await setup(page);
  await openWithRuns(page, "widget", [savedRun("widget", "saved_widget", "Saved flight widget")]);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.getByRole("button", { name: /^Saved flight widget/ }).click();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  await page.getByRole("combobox", { name: "Choose page", exact: true }).click();
  await page.getByRole("option", { name: "Aegis", exact: true }).click();
  await page.getByRole("button", { name: "Snake Garden", exact: true }).click();
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Start / continue", exact: true })).toBeVisible({ timeout: 25_000 });
  await expect(page.locator(".chat-history-entry")).toHaveCount(0);
  await page.getByRole("combobox", { name: "Choose page", exact: true }).click();
  await page.getByRole("option", { name: "Widget", exact: true }).click();
  // Back on the Widget page: it opens empty, and its own history is still listed.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading("widget"));
  await page.getByRole("button", { name: /^Saved flight widget/ }).click();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Ask LittlePress", exact: true })).toHaveValue("Saved flight widget");
  await expect(page.getByRole("button", { name: "Snake Garden", exact: true })).toHaveCount(0);
});

async function expectDeleteOffscreen(row: Locator, remove: Locator) {
  await expect.poll(async () => {
    const bounds = (await row.boundingBox())!;
    return (await remove.boundingBox())!.x - (bounds.x + bounds.width);
  }).toBeGreaterThanOrEqual(-1);
  await expect(remove).toHaveCSS("opacity", "1");
}

for (const kind of ["report", "widget"] as const) {
  test(`${kind}: generate, reload, reopen from this browser, search and delete without regenerating`, async ({ page, context }) => {
    const { generations, usageCalls } = await setup(page);
    await generate(page, kind);
    await expect(page.getByRole("button", { name: "History info", exact: true })).toBeVisible();
    await expect(page.locator(".history-info")).toBeHidden();
    // The run is saved in this browser, and its usage is added once the service reports it.
    await expect.poll(async () => (await readRuns(page, kind))[0]?.usage).toMatchObject({ model_calls: 0 });
    const [run] = await readRuns(page, kind);
    expect(run.product).toBe(kind);
    const usageBeforeReload = usageCalls();
    let requests = 0;
    page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/")) requests += 1; });
    await page.reload();
    // The page opens empty: the run is listed but not opened until it is picked.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading(kind));
    const entry = page.locator(".chat-history-entry");
    await expect(entry).toHaveCount(1);
    await expect(entry).toHaveAttribute("aria-pressed", "false");
    await entry.click();
    await expect(entry).toHaveAttribute("aria-pressed", "true");
    expect(generations()).toBe(1);
    if (kind === "report") {
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(generatedTitle);
      await expect(page.locator(".report-main")).toHaveAttribute("aria-busy", "false");
      await expect(page.locator(".report-body .a2ui-surface")).toBeVisible();
      await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
      await page.getByRole("tab", { name: "Request", exact: true }).click();
      await expect(page.locator(".options-panel")).toContainText("The request saved with this history record.");
      await page.getByRole("tab", { name: "Run", exact: true }).click();
    } else {
      await expect(page.getByText(restoredNote, { exact: true })).toBeVisible();
      let actions = 0;
      page.on("request", (request) => { if (request.url().endsWith("/actions")) actions += 1; });
      await page.getByRole("button", { name: "Open boarding pass", exact: true }).click();
      await expect(page.locator(".chat-action-note")).toContainText("restored from history");
      expect(actions).toBe(0);
      await page.getByRole("button", { name: "Options", exact: true }).click();
    }
    // The usage comes with the saved record; the page does not ask the service again.
    await expect(page.locator(".service-usage")).toContainText("No model call");
    expect(usageCalls()).toBe(usageBeforeReload);
    await page.keyboard.press("Escape");
    const search = page.getByRole("searchbox", { name: "Search history" });
    await search.fill("no-such-history");
    await expect(page.getByText("No matching history", { exact: true })).toBeVisible();
    await search.fill("");
    await expect(page.locator(".chat-history-entry")).toHaveCount(1);
    // Listing, searching and opening never ask the service for history.
    const historyRequests = requests;
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: `${shots}/${kind}-1440.png`, animations: "disabled" });
    await page.getByRole("button", { name: "History info", exact: true }).hover();
    await expect(page.getByRole("tooltip")).toContainText("Saved only in this browser.");
    await mkdir(`${shots}/history-help`, { recursive: true });
    await page.screenshot({ path: `${shots}/history-help/${kind}-info-open-1440.png`, animations: "disabled" });
    await page.mouse.move(600, 400);
    await expect(page.getByRole("tooltip")).toBeHidden();
    // Another tab of the same browser sees the same history.
    const reopened = await context.newPage();
    await setup(reopened);
    await reopened.goto(page.url());
    await expect(reopened.locator(".chat-history-entry")).toHaveCount(1);
    await reopened.close();
    await dragHistoryRow(page, page.locator(".history-row"));
    await page.locator('.chat-history-list button[aria-label^="Delete "]').click();
    await expect(page.locator(".chat-history-entry")).toHaveCount(0);
    expect(await readRuns(page, kind)).toHaveLength(0);
    // The run on screen goes with its record, back to the empty start.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading(kind));
    if (kind === "widget") await expect(page.getByText(restoredNote, { exact: true })).toHaveCount(0);
    expect(requests).toBe(historyRequests);
    await page.reload();
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(page.getByText("No generation history yet", { exact: true })).toBeVisible();
    expect(generations()).toBe(1);
  });

  test(`${kind}: mouse drag reveals deletion without opening, hover stays hidden and keyboard works`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    const { generations } = await setup(page);
    await generate(page, kind);
    const row = page.locator(".history-row").first();
    const entry = row.locator(".chat-history-entry");
    const remove = row.getByRole("button", { name: /^Delete / });
    await page.mouse.move(700, 500);
    await expectDeleteOffscreen(row, remove);
    await entry.hover();
    await expectDeleteOffscreen(row, remove);
    await entry.focus();
    await entry.press("Tab");
    await expect(remove).toBeFocused();
    await expect(remove).toHaveCSS("opacity", "1");
    await expect.poll(async () => {
      const bounds = (await row.boundingBox())!;
      return (await remove.boundingBox())!.x - (bounds.x + bounds.width - 44);
    }).toBeCloseTo(0, 0);
    await page.getByRole("button", { name: "History info", exact: true }).focus();
    await expectDeleteOffscreen(row, remove);
    await entry.evaluate((element) => {
      element.addEventListener("click", () => element.setAttribute("data-open-click", "true"));
    });
    const rowBox = (await row.boundingBox())!;
    const entryStart = (await entry.boundingBox())!.x;
    const deleteStart = (await remove.boundingBox())!.x;
    await page.mouse.move(rowBox.x + rowBox.width / 2, rowBox.y + 20);
    await page.mouse.down();
    await page.mouse.move(rowBox.x + rowBox.width / 2 - 24, rowBox.y + 20, { steps: 4 });
    await mkdir(`${shots}/history-slide`, { recursive: true });
    await page.screenshot({ path: `${shots}/history-slide/${kind}-partial-1440.png`, animations: "disabled" });
    expect(entryStart - (await entry.boundingBox())!.x).toBeCloseTo(24, 0);
    expect(deleteStart - (await remove.boundingBox())!.x).toBeCloseTo(24, 0);
    await expect(remove).toHaveCSS("opacity", "1");
    expect(await remove.evaluate((element) => getComputedStyle(element).transitionProperty)).not.toMatch(/(^|,\s*)(opacity|all)(,|$)/);
    await page.mouse.up();
    await dragHistoryRow(page, row, 70);
    const drag = (dx: number) => dragHistoryRow(page, row, dx);
    await drag(-70);
    await expect(row).toHaveAttribute("data-revealed", "true");
    await expect(entry).not.toHaveAttribute("data-open-click");
    await page.mouse.move(700, 500);
    await expect(remove).toHaveCSS("opacity", "1");
    await mkdir(`${shots}/history-swipe`, { recursive: true });
    await page.screenshot({ path: `${shots}/history-swipe/${kind}-revealed-1440.png`, animations: "disabled" });
    await drag(70);
    await expect(row).toHaveAttribute("data-revealed", "false");
    await drag(-12);
    await expect(row).toHaveAttribute("data-revealed", "false");
    await expect(entry).not.toHaveAttribute("data-open-click");
    await drag(-70);
    await page.getByRole("searchbox", { name: "Search history" }).click();
    await expect(row).toHaveAttribute("data-revealed", "false");
    await page.mouse.move(700, 500);
    await expectDeleteOffscreen(row, remove);
    await page.screenshot({ path: `${shots}/history-swipe/${kind}-default-1440.png`, animations: "disabled" });
    await entry.click();
    await expect(entry).toHaveAttribute("data-open-click", "true");
    await entry.press("Tab");
    await remove.press("Enter");
    await expect(page.locator(".chat-history-entry")).toHaveCount(0);
    expect(await readRuns(page, kind)).toHaveLength(0);
    await page.reload();
    await expect(page.locator(".chat-history-entry")).toHaveCount(0);
    expect(generations()).toBe(1);
  });

  test(`${kind}: history info appears on hover and keyboard focus without filling the rail`, async ({ page }) => {
    await setup(page);
    await page.goto(pagePath(kind));
    await expect(page.getByRole("button", { name: "History info", exact: true })).toHaveCount(0);
    const history = page.getByRole("button", { name: "History", exact: true });
    await history.click();
    const help = page.getByRole("button", { name: "History info", exact: true });
    const info = page.getByRole("tooltip");
    await expect(help).toBeVisible();
    await expect(info).toBeHidden();
    await help.hover();
    await expect(info).toContainText("Saved only in this browser.");
    await expect(info).toContainText("The latest 50 runs on this page are kept. Clearing this site's data in the browser removes them.");
    await expect(info).not.toContainText("server");
    await page.mouse.move(600, 400);
    await expect(info).toBeHidden();
    await history.press("Tab");
    await expect(help).toBeFocused();
    await expect(info).toBeVisible();
    await help.press("Escape");
    await expect(info).toBeHidden();
  });

  test(`${kind}: remembers either library tab when history is empty`, async ({ page, context }) => {
    await setup(page);
    await page.goto(pagePath(kind));
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(page.getByText("No generation history yet", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByText("No generation history yet", { exact: true })).toBeVisible();
    if (kind === "report") {
      await mkdir(shots, { recursive: true });
      await page.screenshot({ path: `${shots}/report-empty-history-tab-restored.png`, animations: "disabled" });
    }
    const reopened = await context.newPage();
    await setup(reopened);
    await reopened.goto(page.url());
    await expect(reopened.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
    await reopened.close();
    await page.getByRole("button", { name: "Presets", exact: true }).click();
    await page.reload();
    await expect(page.getByRole("button", { name: "Presets", exact: true })).toHaveAttribute("aria-pressed", "true");
  });

  test(`${kind}: a reload opens empty and keeps the saved tab`, async ({ page }) => {
    await setup(page);
    await generate(page, kind);
    await page.getByRole("button", { name: "Presets", exact: true }).click();
    await page.reload();
    await expect(page.getByRole("button", { name: "Presets", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading(kind));
    await expect(page.getByText(restoredNote, { exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(page.locator(".chat-history-entry")).toHaveCount(1);
    await expect(page.locator(".chat-history-entry")).toHaveAttribute("aria-pressed", "false");
  });

  test(`${kind}: a record deleted in another tab leaves the list when opened, and a reload after that shows no warning`, async ({ page }) => {
    await setup(page);
    const kept = savedRun(kind, "run_kept", "Kept record", "2026-10-22T08:00:00.000Z");
    await openWithRuns(page, kind, [kept, savedRun(kind, "run_gone", "Deleted in another tab", "2026-10-22T09:00:00.000Z")]);
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(page.locator(".chat-history-entry")).toHaveCount(2);
    await writeRuns(page, kind, [kept]);
    await page.locator(".chat-history-entry", { hasText: "Deleted in another tab" }).click();
    await expect(page.locator(".history-feedback")).toContainText("This record no longer exists");
    await expect(page.locator(".chat-history-entry")).toHaveCount(1);
    const keptEntry = page.locator(".chat-history-entry", { hasText: "Kept record" });
    await keptEntry.click();
    await expect(page.locator(".history-feedback")).toHaveCount(0);
    await expect(keptEntry).toHaveAttribute("aria-pressed", "true");
    // The record on screen is then deleted in another tab: reloading shows the list without a warning.
    await writeRuns(page, kind, []);
    await page.reload();
    await expect(page.getByText("No generation history yet", { exact: true })).toBeVisible();
    await expect(page.locator(".history-feedback")).toHaveCount(0);
    expect(await page.evaluate((product) => localStorage.getItem(`littlepress.playground.history-selected.v1.${product}`), kind)).toBeNull();
  });

  test(`${kind}: the list reads more pages and searches by title`, async ({ page }) => {
    await setup(page);
    const runs = Array.from({ length: 25 }, (_, index) => savedRun(kind, `run_page_${index}`,
      index === 3 ? "Quarterly margin review" : `Saved run ${index}`, new Date(Date.UTC(2026, 9, 22, 8, index)).toISOString()));
    await openWithRuns(page, kind, runs);
    await page.getByRole("button", { name: "History", exact: true }).click();
    await expect(page.locator(".chat-history-entry")).toHaveCount(20);
    await expect(page.locator(".chat-history-entry").first()).toContainText("Saved run 24");
    await page.getByRole("button", { name: "Load more", exact: true }).click();
    await expect(page.locator(".chat-history-entry")).toHaveCount(25);
    await expect(page.getByRole("button", { name: "Load more", exact: true })).toHaveCount(0);
    await page.getByRole("searchbox", { name: "Search history" }).pressSequentially("quarterly", { delay: 20 });
    await expect(page.locator(".chat-history-entry")).toHaveCount(1);
    await expect(page.locator(".chat-history-entry")).toContainText("Quarterly margin review");
  });
}

test("clearing history deletes every run of the page's kind in this browser, even during a search", async ({ page }) => {
  await setup(page);
  await page.goto("/playground/flow/report");
  await writeRuns(page, "report", [savedRun("report", "run_report_a", "Report A"), savedRun("report", "run_report_b", "Report B")]);
  await writeRuns(page, "widget", [savedRun("widget", "run_widget_a", "Widget A")]);
  await page.reload();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.locator(".chat-history-entry")).toHaveCount(2);
  await page.getByRole("searchbox", { name: "Search history" }).fill("Report A");
  await expect(page.locator(".chat-history-entry")).toHaveCount(1);
  let message = "";
  page.once("dialog", (dialog) => { message = dialog.message(); void dialog.accept(); });
  await page.getByRole("button", { name: "Clear history", exact: true }).click();
  await expect(page.getByText("No matching history", { exact: true })).toBeVisible();
  expect(message).toContain("not only the ones matching your search");
  expect(message).toContain("deleted from this browser");
  expect(await readRuns(page, "report")).toHaveLength(0);
  expect((await readRuns(page, "widget")).map((run) => run.run_id)).toEqual(["run_widget_a"]);
});

test("a failed deletion keeps the record and can be tried again", async ({ page }) => {
  await setup(page);
  await openWithRuns(page, "report", [savedRun("report", "run_keep", "Report to delete")]);
  // The browser refuses the next change to the history (a locked or full store).
  await page.evaluate(() => {
    const remove = Storage.prototype.removeItem;
    Storage.prototype.removeItem = function (key: string) {
      if (key.startsWith("littlepress.playground.history.")) {
        Storage.prototype.removeItem = remove;
        throw new DOMException("Refused", "SecurityError");
      }
      return remove.call(this, key);
    };
  });
  await page.getByRole("button", { name: "History", exact: true }).click();
  await dragHistoryRow(page, page.locator(".history-row"));
  await page.getByRole("button", { name: "Delete Report to delete", exact: true }).click();
  await expect(page.locator(".history-feedback")).toContainText("History could not be deleted. Try deleting it again.");
  await expect(page.locator(".chat-history-entry")).toHaveCount(1);
  await dragHistoryRow(page, page.locator(".history-row"));
  await page.getByRole("button", { name: "Delete Report to delete", exact: true }).click();
  await expect(page.locator(".chat-history-entry")).toHaveCount(0);
  await expect(page.locator(".history-feedback")).toHaveCount(0);
  expect(await readRuns(page, "report")).toHaveLength(0);
});

test("a browser that refuses storage says history is not kept, and generating still works", async ({ page }) => {
  const { generations } = await setup(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { configurable: true, get() { throw new DOMException("Refused", "SecurityError"); } });
  });
  await page.goto(reportPresetPath());
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(generatedTitle);
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByText("This browser does not allow the page to save history.", { exact: true })).toBeVisible();
  await expect(page.locator(".chat-history-entry")).toHaveCount(0);
  await expect(page.getByRole("searchbox", { name: "Search history" })).toHaveCount(0);
  await expect(page.locator(".history-feedback")).toHaveCount(0);
  expect(generations()).toBe(1);
});

test("runs are kept only in this browser's local storage, one list per page", async ({ page }) => {
  await setup(page);
  // The last-viewed run ID that pages used to keep is removed on the next visit.
  await page.goto(pagePath("report"));
  await page.evaluate(() => {
    for (const product of ["report", "widget"]) localStorage.setItem(`littlepress.playground.history-selected.v1.${product}`, "run_old");
  });
  await generate(page, "report");
  await generate(page, "widget");
  const stored = await page.evaluate(async () => ({
    databases: (await indexedDB.databases()).map((database) => database.name),
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage),
  }));
  expect(stored.databases).toEqual([]);
  expect(stored.session).toEqual([]);
  expect(stored.local.filter((key) => key.includes("history")).sort()).toEqual([
    "littlepress.playground.history.v1.report",
    "littlepress.playground.history.v1.widget",
  ]);
  const [reportRun] = await readRuns(page, "report");
  const [widgetRun] = await readRuns(page, "widget");
  expect(reportRun.artifact.report.title).toBe(generatedTitle);
  expect(widgetRun.request.question).toBe(widgets.scenarios[0].prompt);
});

test("library choices are separate per page and a Report preset URL keeps the saved tab", async ({ page }) => {
  await setup(page);
  await page.goto("/playground/flow/report");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.goto("/playground/flow/chat-widget");
  await expect(page.getByRole("button", { name: "Presets", exact: true })).toHaveAttribute("aria-pressed", "true");
  await page.goto("/playground/flow/report");
  await expect(page.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
  const id = reports.scenarios[1].id;
  const title = reports.entries.find((entry: any) => entry.scenarioId === id).result.document.title;
  await page.goto(`/playground/flow/report?report=${encodeURIComponent(id)}`);
  await expect(page.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".report-main")).toHaveAttribute("aria-busy", "false");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
  await page.reload();
  await expect(page.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
  await page.getByRole("button", { name: "Presets", exact: true }).click();
  await page.getByRole("navigation", { name: "Report presets" }).getByRole("button").first().click();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.reload();
  await expect(page.getByRole("button", { name: "History", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("a blocked preference store still lets the reader switch tabs", async ({ page }) => {
  await setup(page);
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new DOMException("Blocked", "SecurityError"); };
    Storage.prototype.setItem = () => { throw new DOMException("Blocked", "SecurityError"); };
  });
  await page.goto("/playground/flow/report");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.getByText("History could not be read", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Presets", exact: true }).click();
  await expect(page.getByRole("button", { name: "Presets", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("a Report reopened from history names the model its saved usage reports, not the selected one", async ({ page }) => {
  const { usageCalls } = await setup(page);
  // The record keeps the catalog model the run started with and, in the usage, the model the provider named.
  await openWithRuns(page, "report", [savedRun("report", "run_history_usage_model", "Report with a reported model", undefined, {
    engine: "live",
    model: "test/selected-model",
    usage: { provider: "test", model: "provider-named-model", input_tokens: 5, output_tokens: 6, reasoning_tokens: null, estimated_cost_usd: 0.001, model_calls: 1 },
  })], "/playground/flow/report");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.locator(".chat-history-entry").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Report with a reported model");
  const model = page.getByLabel("Run summary").locator("dd").nth(2);
  await expect(model).toHaveText("provider-named-model");
  await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByText(/Generated at/)).toContainText("provider-named-model");
  await expect(page.getByText(/Generated at/)).not.toContainText("selected-model");
  // The usage came with the record; the service is not asked.
  expect(usageCalls()).toBe(0);
});

test("Report restores the exact request text and saved usage when the service is unavailable", async ({ page }) => {
  const { generations } = await setup(page);
  await page.goto("/playground/flow/report");
  // The switch to a pasted request is in the Run settings; the panel stays open on a wide window.
  await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Paste a request", exact: true }).click();
  await page.getByRole("button", { name: "Close options", exact: true }).click();
  const request = JSON.stringify({ ...reports.scenarios[0].request, data: { invoice_id: "9007199254740993" } }).replace('"9007199254740993"', "9007199254740993");
  await page.getByRole("textbox", { name: "ReportRequest JSON", exact: true }).fill(request);
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".report-generate-status")).toContainText("Done.");
  await expect.poll(async () => (await readRuns(page, "report"))[0]?.usage).toMatchObject({ model_calls: 0 });
  await page.route("**/api/service/models", (route) => route.fulfill({ status: 503 }));
  await page.route("**/api/service/**/usage", (route) => route.fulfill({ status: 503 }));
  await page.reload();
  await page.getByRole("button", { name: "History", exact: true }).click();
  await expect(page.locator(".chat-history-entry")).toHaveCount(1);
  await page.locator(".chat-history-entry").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(generatedTitle);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.locator(".service-usage")).toContainText("No model call");
  await page.getByRole("tab", { name: "Request", exact: true }).click();
  await page.getByRole("button", { name: "Show more", exact: true }).click();
  await page.locator(".report-request-json summary").click();
  await expect(page.locator(".report-request-json pre")).toContainText("9007199254740993");
  expect(generations()).toBe(1);
});

for (const kind of ["report", "widget"] as const) {
  test(`${kind}: retrying a failed read lists the saved run without another reload`, async ({ page }) => {
    const { generations } = await setup(page);
    await generate(page, kind);
    // The browser refuses to read the history once, then recovers.
    await page.addInitScript(() => {
      const get = Storage.prototype.getItem;
      let refused = false;
      Storage.prototype.getItem = function (key: string) {
        if (!refused && key.startsWith("littlepress.playground.history.v1.")) {
          refused = true;
          throw new DOMException("Refused", "SecurityError");
        }
        return get.call(this, key);
      };
    });
    await page.reload();
    const retry = page.getByRole("button", { name: "Read history again", exact: true });
    await expect(retry).toBeVisible();
    await expect(page.locator(".history-feedback")).toContainText("History could not be read.");
    if (kind === "report") {
      await mkdir(shots, { recursive: true });
      await page.screenshot({ path: `${shots}/report-list-retry.png`, animations: "disabled" });
    }
    await retry.click();
    const entry = page.locator(".chat-history-entry");
    await expect(entry).toHaveCount(1);
    // The page stays on its empty start; the saved run opens when picked.
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading(kind));
    await entry.click();
    await expect(entry).toHaveAttribute("aria-pressed", "true");
    if (kind === "report") await expect(page.getByRole("heading", { level: 1 })).toHaveText(generatedTitle);
    else await expect(page.getByText(restoredNote, { exact: true })).toBeVisible();
    expect(generations()).toBe(1);
  });
}

test.describe("touch history", () => {
  test.use({ hasTouch: true });
  for (const kind of ["report", "widget"] as const) {
    test(`${kind}: touch swipe reveals explicit delete and preserves vertical scrolling`, async ({ page, context, browserName }) => {
      test.skip(browserName !== "chromium", "Trusted touch swipes use Chromium's input protocol.");
      await setup(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await openWithRuns(page, kind, Array.from({ length: 13 }, (_, index) =>
        savedRun(kind, `run_touch_${index}`, `Touch record ${index}`, new Date(Date.UTC(2026, 9, 22, 9, 30 - index)).toISOString())));
      await page.getByRole("button", { name: "Expand navigation", exact: true }).tap();
      await page.getByRole("button", { name: "History", exact: true }).tap();
      await expect(page.locator(".chat-history-entry")).toHaveCount(13);
      const row = page.locator(".history-row").first();
      const remove = row.getByRole("button", { name: /^Delete / });
      await expectDeleteOffscreen(row, remove);
      const client = await context.newCDPSession(page);
      async function swipe(dx: number, dy = 0) {
        const box = (await row.boundingBox())!;
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let i = 1; i <= 8; i++) {
          await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx * i / 8, y: y + dy * i / 8 }] });
        }
        await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      }
      await swipe(-70);
      await expect(row).toHaveAttribute("data-revealed", "true");
      await expect(remove).toHaveCSS("opacity", "1");
      await expect(page.locator(".chat-history-entry")).toHaveCount(13);
      await mkdir(`${shots}/history-swipe`, { recursive: true });
      await page.screenshot({ path: `${shots}/history-swipe/${kind}-revealed-390.png`, animations: "disabled" });
      await swipe(70);
      await expect(row).toHaveAttribute("data-revealed", "false");
      await expectDeleteOffscreen(row, remove);
      await swipe(2, -60);
      await expect(row).toHaveAttribute("data-revealed", "false");
      await expect.poll(() => page.locator(".chat-history-list").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
      await page.locator(".chat-history-list").evaluate((element) => { element.scrollTop = 0; });
      await swipe(-70);
      await remove.tap();
      await expect(page.locator(".chat-history-entry")).toHaveCount(12);
      expect((await readRuns(page, kind)).map((run) => run.run_id)).not.toContain("run_touch_0");
      await client.detach();
    });
  }
  for (const kind of ["report", "widget"] as const) {
    test(`Chinese narrow-screen ${kind} history explains where it is kept on tap`, async ({ page }) => {
      await setup(page);
      await page.setViewportSize({ width: 390, height: 844 });
      await page.goto(`${pagePath(kind)}?lang=zh-Hans`);
      await page.getByRole("button", { name: "展开导航", exact: true }).click();
      await page.getByRole("button", { name: "历史", exact: true }).click();
      await expect(page.getByRole("tooltip")).toBeHidden();
      await page.getByRole("button", { name: "历史说明", exact: true }).tap();
      await expect(page.getByText("只保存在这个浏览器里。", { exact: true })).toBeVisible();
      await expect(page.getByRole("tooltip")).toContainText("本页保留最近 50 条。在浏览器里清除本站数据会删掉它们。");
      const box = await page.getByRole("tooltip").boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(390);
      await expect.poll(() => page.getByRole("tooltip").evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const hit = document.elementFromPoint(rect.left + 16, rect.top + 16);
        return { inside: rect.top >= 0 && rect.bottom <= window.innerHeight, onTop: element.contains(hit) };
      })).toMatchObject({ inside: true, onTop: true });
      await mkdir(`${shots}/history-help`, { recursive: true });
      await page.screenshot({ path: `${shots}/history-help/${kind}-info-open-390-zh.png`, animations: "disabled" });
      await page.getByRole("searchbox", { name: "搜索历史", exact: true }).tap();
      await expect(page.getByRole("tooltip")).toBeHidden();
    });
  }
});
