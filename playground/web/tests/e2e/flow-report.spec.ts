import { readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { expect, test, type Page, type Route } from "@playwright/test";
import { reportPresetPath } from "./openPreset";
import { reportPresetOrder } from "../../src/playground/presetOrder.ts";

type Doc = Record<string, any>;
const catalogText = readFileSync(new URL("../../public/presets/report/catalog.json", import.meta.url), "utf8");
// Keep navigation and history tests on the original saved report; live bakes may change its sections.
const legacySample: Doc = JSON.parse(readFileSync(new URL("../fixtures/report-hand-authored.json", import.meta.url), "utf8"));
const catalog = (): Doc => {
  const value = JSON.parse(catalogText);
  value.scenarios = value.scenarios.map((s: Doc) => s.id === legacySample.scenario.id ? structuredClone(legacySample.scenario) : s);
  value.entries = value.entries.map((e: Doc) => e.scenarioId === legacySample.scenario.id ? structuredClone(legacySample.entry) : e);
  return value;
};
const chineseCatalog: Doc = JSON.parse(readFileSync(new URL("../../public/presets/report/catalog.zh.json", import.meta.url), "utf8"));
const scenario = (id: string): Doc => catalog().scenarios.find((item: Doc) => item.id === id);
const savedEntry = (id: string): Doc => catalog().entries.find((item: Doc) => item.scenarioId === id);
const sample = (): Doc => savedEntry("marketing-profit-conflict").result.document;
const sampleTitle = "Sales rose, but paid ads pulled contribution profit down";
const sectionTitles = ["Summary", "Key measures on one basis", "Which channel moved profit", "What looks unusual in paid ads", "What to check next"];
const lastSection = sectionTitles.at(-1)!;
const heading = (doc: Doc, id: string) => doc.body.messages[0].createSurface.components.find((component: Doc) => component.id === id);
const toc = (page: Page) => page.getByRole("navigation", { name: "Sections", exact: true });
const rail = (page: Page) => page.getByRole("complementary", { name: "Preset and history library" });
const presetList = (page: Page) => rail(page).getByRole("navigation", { name: "Report presets" });
const panel = (page: Page) => page.locator("#options-panel");
const composer = (page: Page) => page.locator(".report-composer-dock");
const optionsButton = (page: Page) => composer(page).getByRole("button", { name: "Options", exact: true });
/** Opens Options (unfolding the composer first if the page has folded it) on the given tab. */
async function openOptions(page: Page, tab: "Run" | "Request" = "Run") {
  const folded = page.locator(".report-composer-folded");
  if (await folded.isVisible()) await folded.click();
  await optionsButton(page).click();
  await panel(page).getByRole("tab", { name: tab, exact: true }).click();
}
const questionBox = (page: Page) => composer(page).getByRole("textbox", { name: "Question", exact: true });
const pasteBox = (page: Page) => composer(page).getByRole("textbox", { name: "ReportRequest JSON" });
/** Switches the composer's box to a pasted request from the Run settings in Options; focus goes to the box. */
async function usePasteBox(page: Page) {
  if (await panel(page).isVisible()) await panel(page).getByRole("tab", { name: "Run", exact: true }).click();
  else await openOptions(page);
  await panel(page).getByRole("region", { name: "Run settings", exact: true }).getByRole("button", { name: "Paste a request", exact: true }).click();
  await expect(pasteBox(page)).toBeFocused();
}
const generateButton = (page: Page) => composer(page).getByRole("button", { name: "Generate", exact: true });
const historyTab = (page: Page) => rail(page).getByRole("button", { name: "History", exact: true });
const presetsTab = (page: Page) => rail(page).getByRole("button", { name: "Presets", exact: true });
const pageScrollWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth);
const scrollPage = (page: Page, y: number) => page.evaluate((top) => new Promise<void>((resolve) => {
  window.scrollTo(0, top);
  requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
}), y);

async function servePresets(page: Page, presets: Array<{ id: string; doc: Doc }>) {
  const base = catalog();
  const input = base.scenarios[0];
  const template = base.entries[0];
  const body = {
    ...base,
    scenarios: presets.map(({ id }) => ({ ...input, id, title: id })),
    entries: presets.map(({ id, doc }) => ({ ...template, id: `baked-${id}`, scenarioId: id, title: doc.title, result: { document: doc, answer: `Answer for ${id}.`, run: null } })),
  };
  await page.route("**/presets/report/catalog.json", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) }));
}

test.beforeEach(async ({ page }) => {
  await page.route("**/presets/report/catalog.json", route => route.fulfill({ json: catalog() }));
  await page.route("**/api/service/models", (route) => route.fulfill({
    json: { engine: "offline", models: [], defaults: { widget: null, report: null } },
  }));
});

test("saved Report presets open without starting generation", async ({ page }) => {
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") posts += 1;
  });
  await page.goto("/playground/flow/report");
  for (const entry of catalog().entries) {
    await presetList(page).getByRole("button", { name: scenario(entry.scenarioId).title, exact: true }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(entry.result.document.title);
    await expect(page.locator(".report-body .a2ui-surface")).toBeVisible();
    await expect(page.locator(".report-body")).not.toContainText("这份草稿没有经过模型读取数据");
    await expect(page.getByRole("alert")).toHaveCount(0);
  }
  expect(posts).toBe(0);
});

test("a stale debug preference cannot restore the retired Report path", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("littlepress.playground.report-generation-mode", "debug");
  });
  await page.goto("/playground/flow/report");
  await expect(page.getByRole("combobox", { name: "Generation mode" })).toHaveCount(0);
  // The formal path with the offline engine: the model's place in the composer row says so.
  await expect(composer(page).getByText("Offline engine", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() =>
    localStorage.getItem("littlepress.playground.report-generation-mode"))).toBeNull();
});

test("new Report keeps question and pasted-request inputs", async ({ page }) => {
  await page.goto("/playground/flow/report");
  await page.getByRole("button", { name: "New report", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Question", exact: true })).toBeVisible();
  // The composer holds the question with its example's key, the Options button, the model and
  // Generate; the switch is in Options. The offline engine has no model to choose, so its place is
  // a note, not a menu.
  await expect(composer(page).getByRole("button")).toHaveCount(3);
  await expect(composer(page).getByRole("combobox")).toHaveCount(0);
  await expect(composer(page).getByText("Offline engine", { exact: true })).toBeVisible();
  await usePasteBox(page);
  await expect(page.getByRole("textbox", { name: "ReportRequest JSON" })).toBeVisible();
  await panel(page).getByRole("button", { name: "Ask a question", exact: true }).click();
  await expect(questionBox(page)).toBeFocused();
});


test("on a narrow window, choosing a pasted request in the Run settings closes the sheet and puts focus in the box", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/playground/flow/report");
  await optionsButton(page).click();
  const sheet = page.getByRole("dialog", { name: "Options", exact: true });
  await sheet.getByRole("region", { name: "Run settings", exact: true }).getByRole("button", { name: "Paste a request", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(pasteBox(page)).toBeFocused();
});

// --- The page opens on an empty start: one heading over an empty composer (decided 2026-10-23). ---

const emptyHeading = "What should the report answer?";
const reportExample = "How has global solar capacity grown over the past decade, and which countries added the most?";
const reportExampleZh = "过去十年全球太阳能装机量是怎么增长的？哪些国家贡献最大？";

for (const width of [390, 1440]) {
  test(`the page opens on an empty start that sends nothing until a question is typed at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const bodies = await mockFormalReport(page);
    await page.goto("/playground/flow/report");
    const title = page.getByRole("heading", { level: 1 });
    await expect(title).toHaveText(emptyHeading);
    await expect(page).not.toHaveURL(/report=/);
    await expect(toc(page)).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Preset navigation" })).toHaveCount(0);
    await expect(questionBox(page)).toHaveValue("");
    await expect(questionBox(page)).toHaveAttribute("placeholder", reportExample);
    // The heading sits above the composer and the page does not scroll sideways.
    const headingBox = (await title.boundingBox())!;
    expect(headingBox.y + headingBox.height).toBeLessThan((await page.locator(".report-composer").boundingBox())!.y);
    expect(await pageScrollWidth(page)).toBeLessThanOrEqual(width);
    // Generate needs a question; typing one turns it on (once the models are read).
    await expect(generateButton(page)).toBeDisabled();
    await questionBox(page).fill("How did our regions sell this week?");
    await expect(generateButton(page)).toBeEnabled();
    // Emptied again, the box sends nothing: Enter only says why.
    await questionBox(page).fill("");
    await expect(generateButton(page)).toBeDisabled();
    await questionBox(page).press("Enter");
    await expect(composer(page).locator(".report-generate-status")).toHaveText("Not sent: type a question first.");
    expect(bodies).toEqual([]);
    // No preset is open, so ← and → have nothing to step through.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ArrowRight");
    await expect(title).toHaveText(emptyHeading);
    // No preset is highlighted in the rail (in the menu on a narrow window).
    if (width <= 900) await page.locator(".workspace-menu-button").click();
    await expect(presetList(page).getByRole("button")).toHaveCount(17);
    await expect(presetList(page).locator("[aria-pressed='true']")).toHaveCount(0);
    if (width <= 900) await page.keyboard.press("Escape");
    // A typed question is sent on its own, as before.
    await questionBox(page).fill("How did our regions sell this week?");
    await generateButton(page).click();
    await expect(title).toHaveText(formalTitle);
    expect(bodies).toHaveLength(1);
    const sent = JSON.parse(bodies[0]);
    expect(sent.question).toBe("How did our regions sell this week?");
    expect(sent.data).toBeUndefined();
  });
}

test("the empty start follows the interface language", async ({ page }) => {
  await page.goto("/playground/flow/report?lang=zh-Hans");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("想让报告回答什么问题？");
  const zhBox = composer(page).getByRole("textbox", { name: "问题", exact: true });
  await expect(zhBox).toHaveValue("");
  await expect(zhBox).toHaveAttribute("placeholder", reportExampleZh);
  await expect(composer(page).getByRole("button", { name: "生成", exact: true })).toBeDisabled();
  await expect(composer(page).getByRole("button", { name: "填入示例", exact: true })).toBeVisible();
});

// --- The empty box's example is ready to use: Tab, or its key (decided 2026-10-26). ---

test("Tab in the empty question box puts the example in it; Enter then sends it", async ({ page }) => {
  const bodies = await mockFormalReport(page);
  await page.goto("/playground/flow/report");
  const box = questionBox(page);
  const example = composer(page).locator(".composer-example");
  await expect(box).toHaveAttribute("placeholder", reportExample);
  await expect(example).toHaveText(`${reportExample}TabUse`);
  await box.focus();
  await page.keyboard.press("Tab");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(reportExample);
  await expect(example).toHaveCount(0);
  await expect(generateButton(page)).toBeEnabled();
  expect(bodies).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(formalTitle);
  expect(bodies).toHaveLength(1);
  const sent = JSON.parse(bodies[0]);
  expect(sent.question).toBe(reportExample);
  expect(sent.data).toBeUndefined();
});

test("with a preset open the question box offers no example: Generate runs the preset again", async ({ page }) => {
  await page.goto(reportPresetPath("fpa-3"));
  await expect(questionBox(page)).toHaveAttribute("placeholder", "Ask a question, or press Generate to run this preset again");
  await expect(composer(page).locator(".composer-example")).toHaveCount(0);
  await expect(composer(page).getByRole("button", { name: "Use the example", exact: true })).toHaveCount(0);
  // Tab moves on as usual.
  await questionBox(page).focus();
  await page.keyboard.press("Tab");
  await expect(questionBox(page)).not.toBeFocused();
  await expect(questionBox(page)).toHaveValue("");
});

test("a pasted request has no example to use", async ({ page }) => {
  await page.goto("/playground/flow/report");
  await usePasteBox(page);
  await expect(composer(page).locator(".composer-example")).toHaveCount(0);
});

test("New report goes back to the empty start from a preset and from a generated report", async ({ page }) => {
  const bodies = await mockFormalReport(page);
  const newReport = rail(page).getByRole("button", { name: "New report", exact: true });
  const title = page.getByRole("heading", { level: 1 });
  // A preset link still opens that preset.
  await page.goto(reportPresetPath("fpa-3"));
  await expect(title).toHaveText(savedEntry("fpa-3").result.document.title);
  await expect(presetList(page).getByRole("button", { name: scenario("fpa-3").title, exact: true })).toHaveAttribute("aria-pressed", "true");
  await questionBox(page).fill("A half-typed question");
  await newReport.click();
  await expect(title).toHaveText(emptyHeading);
  await expect(page).not.toHaveURL(/report=/);
  await expect(questionBox(page)).toBeFocused();
  await expect(questionBox(page)).toHaveValue("");
  await expect(presetList(page).locator("[aria-pressed='true']")).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Preset navigation" })).toHaveCount(0);
  await expect(generateButton(page)).toBeDisabled();
  // From a report generated on this page.
  await questionBox(page).fill("How did our regions sell this week?");
  await generateButton(page).click();
  await expect(title).toHaveText(formalTitle);
  expect(bodies).toHaveLength(1);
  await newReport.click();
  await expect(title).toHaveText(emptyHeading);
  await expect(questionBox(page)).toBeFocused();
  await expect(questionBox(page)).toHaveValue("");
  // A preset still opens from the rail.
  await presetList(page).getByRole("button", { name: scenario("fpa-3").title, exact: true }).click();
  await expect(title).toHaveText(savedEntry("fpa-3").result.document.title);
  await expect(page).toHaveURL(/report=fpa-3/);
});

test("New report during a run shows the empty start; the run goes on in the background and its report is not shown", async ({ page }) => {
  const stream = await controlFormalStream(page);
  await page.goto(reportPresetPath());
  await expect(generateButton(page)).toBeEnabled();
  await generateButton(page).click();
  await stream.send([{ event: "started", stage: "authoring" }, { event: "progress", report: partialDocument(1), answer: "Draft", sections_written: 1 }]);
  await expect(bodyHeadings(page)).toHaveCount(1);
  await rail(page).getByRole("button", { name: "New report", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading);
  await expect(page.locator(".report-generating")).toHaveText("A new report is being written in the background: 1 section written so far.");
  await expect(composer(page).getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await stream.send([{ event: "completed", stage: "complete", report: formalDocument(), answer: "Checked" }]);
  await expect(composer(page).locator(".report-generate-status")).toContainText("the new one is under History instead");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading);
});

test("New report during a pasted run switches back to a question and lets the run go on", async ({ page }) => {
  const stream = await controlFormalStream(page);
  await page.goto("/playground/flow/report");
  await usePasteBox(page);
  await pasteBox(page).fill(largeIdRequest);
  await generateButton(page).click();
  await stream.send([{ event: "started", stage: "authoring" }, { event: "progress", report: partialDocument(1), answer: "Draft", sections_written: 1 }]);
  await expect(bodyHeadings(page)).toHaveCount(1);
  await rail(page).getByRole("button", { name: "New report", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading);
  await expect(questionBox(page)).toBeFocused();
  await expect(page.locator(".report-generating")).toHaveText("A new report is being written in the background: 1 section written so far.");
  await stream.send([{ event: "completed", stage: "complete", report: formalDocument(), answer: "Checked" }]);
  await expect(composer(page).locator(".report-generate-status")).toContainText("the new one is under History instead");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading);
});

test("cancelling a run after New report stops it and keeps the empty start", async ({ page }) => {
  const stream = await controlFormalStream(page);
  await page.goto(reportPresetPath());
  await expect(generateButton(page)).toBeEnabled();
  await generateButton(page).click();
  await stream.send([{ event: "started", stage: "authoring" }, { event: "progress", report: partialDocument(1), answer: "Draft", sections_written: 1 }]);
  await expect(bodyHeadings(page)).toHaveCount(1);
  await rail(page).getByRole("button", { name: "New report", exact: true }).click();
  await composer(page).getByRole("button", { name: "Stop", exact: true }).click();
  await expect(composer(page).locator(".report-generate-status")).toHaveText("Stopped after 1 section was written. The unfinished report was not kept.");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(emptyHeading);
  // Stop was the send button; it is Generate again and keeps focus.
  await expect(composer(page).getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  await expect(generateButton(page)).toBeFocused();
});

// Restored coverage for still-supported Report reading and layout behavior.

test("a table of contents entry moves the reader and keyboard focus to its heading", async ({ page }) => {
  await page.goto(reportPresetPath());
  const target = page.locator(".report-body").getByRole("heading", { name: "What looks unusual in paid ads" });
  // The report is drawn in a shadow root (shared/preview); the contents reach into it.
  expect(await target.evaluate((element) => element.getRootNode() instanceof ShadowRoot)).toBe(true);
  await toc(page).getByRole("button", { name: "What looks unusual in paid ads" }).click();
  await expect(target).toBeFocused();
  await expect(target).toHaveAttribute("tabindex", "-1");
  // Scrolling is smooth unless the reader asked for reduced motion. The heading settles
  // near the top, or as high as it can go when the page ends first.
  await expect.poll(() => target.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const atEnd = Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight;
    return top >= 0 && (top < 80 || atEnd);
  })).toBe(true);
  await expect(target).toBeInViewport();

  // Keyboard: Enter and Space both work on the entries.
  await page.evaluate(() => window.scrollTo(0, 0));
  await toc(page).getByRole("button", { name: "Key measures on one basis" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".report-body").getByRole("heading", { name: "Key measures on one basis" })).toBeFocused();
  await toc(page).getByRole("button", { name: lastSection }).focus();
  await page.keyboard.press("Space");
  const last = page.locator(".report-body").getByRole("heading", { name: lastSection });
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport();
  await page.waitForFunction(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
  // The last section's heading reaches the top of the window, not just somewhere on screen.
  // Locating scrolls smoothly, so wait for the scroll to settle before measuring.
  await expect
    .poll(() => last.evaluate((element) => element.getBoundingClientRect().top), { timeout: 3000 })
    .toBeLessThanOrEqual(140);
  // The focused heading is not a Tab stop: Tab moves on to what follows it.
  await page.keyboard.press("Tab");
  await expect(last).not.toBeFocused();
});

test("duplicate section titles still go to their own heading", async ({ page }) => {
  const doc = sample();
  doc.report_id = "duplicate-titles";
  for (const [index, id] of [[2, "title_10"], [3, "title_15"]] as const) {
    heading(doc, id).text = "Details";
    doc.sections[index].title = "Details";
  }
  await servePresets(page, [{ id: "duplicate-titles", doc }]);
  await page.goto(reportPresetPath("duplicate-titles"));
  const entries = toc(page).getByRole("button", { name: "Details" });
  await expect(entries).toHaveCount(2);
  await entries.nth(1).click();
  const headings = page.locator(".report-body").getByRole("heading", { name: "Details" });
  await expect(headings.nth(1)).toBeFocused();
  await entries.nth(0).click();
  await expect(headings.nth(0)).toBeFocused();
});

test("a broken preset list shows what is wrong and a retry, never a dead table of contents", async ({ page }) => {
  let broken = true;
  await page.route("**/presets/report/catalog.json", (route) => broken
    ? route.fulfill({ contentType: "application/json", body: "{\"version\": 1," })
    : route.fallback());
  await page.goto(reportPresetPath());
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("The report did not open.");
  await expect(alert).toContainText("The preset list presets/report/catalog.json is not in the expected format.");
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(0);
  await expect(toc(page)).toHaveCount(0);

  broken = false;
  await alert.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleTitle);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a saved result that fails the section checks lists the problem", async ({ page }) => {
  const doc = sample();
  doc.report_id = "bad-target";
  doc.sections[3].target.component_id = "title_99";
  await servePresets(page, [{ id: "bad-target", doc }]);
  await page.goto(reportPresetPath("bad-target"));
  await expect(page.getByRole("alert")).toContainText("presets/report/catalog.json (bad-target) does not pass the report checks:");
  await expect(page.getByRole("alert")).toContainText("sections[3].target.component_id: the body has no component “title_99”.");
  await expect(toc(page)).toHaveCount(0);
});

test("an unknown preset in the address is named, not swapped for another", async ({ page }) => {
  await page.goto("/playground/flow/report?report=not-a-sample");
  await expect(page.getByRole("alert")).toContainText("There is no preset called “not-a-sample”.");
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(0);
  await expect(page.getByRole("alert").getByRole("button")).toHaveCount(0);
});

test("narrow widths keep the page from scrolling sideways; wide tables scroll on their own", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(reportPresetPath());
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleTitle);
  expect(await pageScrollWidth(page)).toBeLessThanOrEqual(390);
  // Like the Widget page below 900 px: the rail (in the workspace menu) and Options start closed.
  const railToggle = page.locator(".workspace-menu-button");
  await expect(railToggle).toHaveAttribute("aria-expanded", "false");
  await expect(rail(page)).toBeHidden();
  await expect(panel(page)).toHaveCount(0);
  // The composer is under the report at every width, not in the sheet.
  await expect(generateButton(page)).toBeVisible();
  const table = page.locator(".report-body table").nth(1);
  const scroller = table.locator("xpath=..");
  expect(await scroller.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);

  // The page scrolls here. The logo, switcher and menu stay in one full-width bar at the top and
  // nothing else sits on the report text: Settings is in the menu.
  await page.evaluate(() => window.scrollTo(0, 900));
  expect(await page.locator(".workspace-host-identity").boundingBox()).toEqual({ x: 0, y: 0, width: 390, height: 56 });
  await expect(page.locator(".workspace-settings-trigger")).toHaveCount(0);
  expect(await page.evaluate(() => Boolean(document.elementFromPoint(16, 72)?.closest(".report-main")))).toBe(true);
  await page.evaluate(() => window.scrollTo(0, 0));

  // The rail opens as an overlay with focus on the open preset; Escape closes it.
  await railToggle.click();
  await expect(rail(page)).toBeVisible();
  await expect(rail(page).getByRole("button", { name: sampleTitle })).toBeFocused();
  expect(await pageScrollWidth(page)).toBeLessThanOrEqual(390);
  await expect(presetList(page).getByRole("button")).toHaveCount(17);
  await page.keyboard.press("Escape");
  await expect(rail(page)).toBeHidden();
  await expect(railToggle).toBeFocused();

  // Picking a preset in the overlay closes it and shows that preset.
  await railToggle.click();
  await presetList(page).getByRole("button", { name: scenario("fpa-3").title, exact: true }).click();
  await expect(rail(page)).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(savedEntry("fpa-3").result.document.title);

  // Options is a modal bottom sheet opened by the Options button in the composer row; Escape
  // closes it and focus goes back to that button.
  // The resize guard can keep the composer open during the preceding scroll.
  const folded = page.locator(".report-composer-folded");
  if (await folded.isVisible()) await folded.click();
  const request = optionsButton(page);
  await expect(request).toHaveAttribute("aria-expanded", "false");
  await request.click();
  const sheet = page.getByRole("dialog", { name: "Options", exact: true });
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveAttribute("aria-modal", "true");
  await expect(sheet.getByRole("tab", { name: "Run", exact: true })).toBeFocused();
  await expect(sheet.getByRole("tab")).toHaveText(["Run", "Request"]);
  await sheet.getByRole("tab", { name: "Request", exact: true }).click();
  await expect(sheet.locator(".report-side-question")).toHaveText(scenario("fpa-3").question);
  await expect.poll(async () => { const box = (await sheet.boundingBox())!; return Math.round(box.y + box.height); }, { message: "the sheet sits on the bottom edge" }).toBe(844);
  expect(await pageScrollWidth(page)).toBeLessThanOrEqual(390);
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(request).toBeFocused();
  // The close button returns focus to the Options button too.
  await request.click();
  await sheet.getByRole("button", { name: "Close options", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(request).toBeFocused();

  // WCAG reflow: 320 CSS px is a 1280 px window at 400% zoom.
  await page.setViewportSize({ width: 320, height: 700 });
  expect(await pageScrollWidth(page)).toBeLessThanOrEqual(320);
  await request.click();
  await expect(sheet).toBeVisible();
  expect(await pageScrollWidth(page)).toBeLessThanOrEqual(320);
  await page.keyboard.press("Escape");
  await railToggle.click();
  await expect(rail(page)).toBeVisible();
  expect(await pageScrollWidth(page)).toBeLessThanOrEqual(320);
});

test("on paper the page is the report alone, light and with nothing after it", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto(reportPresetPath());
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleTitle);
  await openOptions(page);
  await expect(page.locator("html")).toHaveClass(/dark/);

  await page.emulateMedia({ media: "print", colorScheme: "dark" });
  const paper = await page.evaluate(() => {
    const article = document.querySelector("article")!;
    const root = document.documentElement;
    return {
      // The report's body is in a shadow root, so this is the text of the page around it.
      pageText: document.body.innerText.trim(),
      reportText: article.innerText.trim(),
      start: article.getBoundingClientRect().top + window.scrollY,
      afterBody: article.getBoundingClientRect().bottom - article.querySelector(".report-body")!.getBoundingClientRect().bottom,
      afterReport: root.scrollHeight - (article.getBoundingClientRect().bottom + window.scrollY),
      scheme: getComputedStyle(root).colorScheme,
      background: getComputedStyle(document.body).backgroundColor,
    };
  });
  expect(paper.pageText).toBe(paper.reportText);
  expect(paper.reportText).toContain(sampleTitle);
  expect([paper.start, paper.afterBody, paper.afterReport].map(Math.round)).toEqual([0, 0, 0]);
  expect([paper.scheme, paper.background]).toEqual(["light", "rgba(0, 0, 0, 0)"]);
  await expect(page.locator(".report-body .a2ui-surface")).toBeVisible();
});

test("Options opens on the right, closes, and resizing keeps the report, the choice and the reading position", async ({ page }) => {
  await page.goto(reportPresetPath());
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleTitle);
  // Closed by default; the report has the width next to the rail, and nothing on the left.
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByRole("complementary", { name: "Options", exact: true })).toHaveCount(0);
  const main = await page.locator(".report-main").boundingBox();
  expect(Math.round(main!.x + main!.width)).toBe(1440);
  await toc(page).getByRole("button", { name: "Which channel moved profit" }).click();
  const channels = page.locator(".report-body").getByRole("heading", { name: "Which channel moved profit" });
  await expect(channels).toBeFocused();
  // Let the smooth scroll finish before the layout changes.
  await expect.poll(() => channels.evaluate((element) => Math.round(element.getBoundingClientRect().top))).toBeLessThan(80);

  // One Options button in the composer row, after the model picker as on the Widget page.
  await openOptions(page);
  const show = optionsButton(page);
  await expect(show).toHaveAttribute("aria-expanded", "true");
  await expect(show).toHaveAttribute("aria-controls", "options-panel");
  const column = page.getByRole("complementary", { name: "Options", exact: true });
  await expect(column).toBeVisible();
  await expect(column.getByRole("heading", { level: 2, name: "Options", exact: true })).toBeVisible();
  await expect(column.getByRole("tab")).toHaveText(["Run", "Request"]);
  const box = await column.boundingBox();
  expect(Math.round(box!.width)).toBe(344);
  expect(Math.round(box!.x + box!.width)).toBe(1440);
  expect(await pageScrollWidth(page)).toBeLessThanOrEqual(1440);
  // A column that stays in view while the page scrolls, like the rail.
  expect(Math.round(box!.y)).toBe(0);
  expect(Math.round(box!.height)).toBe(1000);
  await column.getByRole("button", { name: "Close options", exact: true }).click();
  await expect(column).toHaveCount(0);
  await expect(show).toHaveAttribute("aria-expanded", "false");
  await expect(show).toBeFocused();
  // The rail stays, as it does on the Widget page.
  await expect(rail(page)).toBeVisible();
  await expect(page.locator(".workspace-settings-trigger")).toBeVisible();

  for (const width of [1280, 1100, 960, 901, 1200, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    expect(await pageScrollWidth(page)).toBeLessThanOrEqual(width);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleTitle);
  }
  await expect(channels).toBeInViewport();
  await openOptions(page);
  await expect(column).toBeVisible();
  await expect(rail(page).getByRole("button", { name: sampleTitle })).toHaveAttribute("aria-pressed", "true");
  await page.setViewportSize({ width: 1201, height: 1000 });
  await expect(column).toBeVisible();
  // Crossing the Options breakpoint closes it; a resize never opens a modal sheet by itself.
  await page.setViewportSize({ width: 1200, height: 1000 });
  await expect(panel(page)).toHaveCount(0);
  await openOptions(page, "Request");
  const sheet = page.getByRole("dialog", { name: "Options", exact: true });
  for (const width of [1100, 901, 1200]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole("tab", { name: "Request", exact: true })).toHaveAttribute("aria-selected", "true");
    expect(await pageScrollWidth(page)).toBeLessThanOrEqual(width);
  }
  // A sheet closes when entering the inline layout too, preserving the selected report.
  await page.setViewportSize({ width: 1201, height: 1000 });
  await expect(panel(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleTitle);
  await openOptions(page, "Request");
  await expect(column.getByRole("tab", { name: "Request", exact: true })).toHaveAttribute("aria-selected", "true");
  await column.getByRole("button", { name: "Close options", exact: true }).click();
  await expect(show).toBeFocused();
});

test("Playground text follows the interface language", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "zh" })));
  await page.goto(reportPresetPath());
  const chineseEntry = chineseCatalog.entries.find((entry: Doc) => entry.scenarioId === "marketing-profit-conflict");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(chineseEntry.result.document.title);
  await expect(page.getByRole("navigation", { name: "章节" })).toBeVisible();
  // The issues' heading follows the interface; the issues stay in the report's language.
  const zhIssues = page.locator(".report-issues");
  await expect(zhIssues.getByRole("heading", { level: 2, name: "需要核实" })).toBeVisible();
  await expect(zhIssues.getByRole("list")).toHaveAttribute("lang", "zh-CN");
  const zhRail = page.getByRole("complementary", { name: "预设与历史库" });
  await expect(zhRail.getByRole("button", { name: "新建报告" })).toBeVisible();
  await expect(zhRail.getByRole("button", { name: "历史", exact: true })).toBeVisible();
  await expect(zhRail.getByRole("searchbox", { name: "搜索预设" })).toHaveAttribute("placeholder", "搜索 17 个预设");
  await composer(page).getByRole("button", { name: "选项", exact: true }).click();
  const zhPanel = page.getByRole("complementary", { name: "选项", exact: true });
  await expect(zhPanel.getByRole("heading", { level: 2, name: "选项" })).toBeVisible();
  await expect(zhPanel.getByRole("tab")).toHaveText(["运行", "请求"]);
  await expect(zhPanel.getByRole("combobox", { name: "Web 主题" })).toBeVisible();
  // The chat answer's labels follow the interface; the answer stays in the report's language.
  await expect(zhPanel.getByRole("heading", { level: 4, name: "给聊天用的回答" })).toBeVisible();
  await expect(zhPanel.getByRole("button", { name: "复制回答" })).toBeVisible();
  await expect(zhPanel.locator(".report-chat-answer-text")).toHaveAttribute("lang", "zh-CN");
  await expect(zhPanel.locator(".report-preset-facts")).toContainText(`模型 ${chineseEntry.model}`);
  await expect(zhPanel.locator(".report-preset-facts")).toContainText("为这个预设编的模拟数据");
  await zhPanel.getByRole("tab", { name: "请求", exact: true }).click();
  const sampleData = chineseCatalog.scenarios.find((s: Doc) => s.id === "marketing-profit-conflict").request.data;
  await expect(zhPanel.locator(".report-side-data-size")).toHaveText(`3 次工具调用 · JSON 共 ${JSON.stringify(sampleData).length.toLocaleString("zh-CN")} 个字符`);
  await expect(page.getByRole("navigation", { name: "预设切换" })).toBeVisible();
  await expect(zhPanel.getByRole("button", { name: "关闭选项" })).toBeVisible();

  // A benchmark preset's data is an object; its size line follows the interface too.
  await zhRail.getByRole("button", { name: chineseCatalog.scenarios.find((s: Doc) => s.id === "fpa-3").title, exact: true }).click();
  await expect(zhPanel.locator(".report-side-data-size")).toContainText("一个对象，");
});

// --- Layout: the rail, the report, and Options on the right while open (decided 2026-10-21). ---

test("Options uses a sheet through 1200 px and a 344 px right column above it", async ({ page }) => {
  for (const width of [900, 901, 1100, 1200, 1201, 1440, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(reportPresetPath());
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleTitle);
    await expect(panel(page)).toHaveCount(0);
    const before = (await page.locator(".report-main").boundingBox())!;
    if (width > 900) await expect(rail(page)).toBeVisible();
    await optionsButton(page).click();
    const options = page.getByRole(width <= 1200 ? "dialog" : "complementary", { name: "Options", exact: true });
    await expect(options).toBeVisible();
    await expect(options.getByRole("tab", { name: "Run", exact: true })).toBeFocused();
    const box = (await options.boundingBox())!;
    const main = (await page.locator(".report-main").boundingBox())!;
    if (width <= 1200) {
      await expect(options).toHaveAttribute("aria-modal", "true");
      expect(main.width, `report width under the sheet at ${width} px`).toBeCloseTo(before.width, 0);
    } else {
      expect(Math.round(box.width), `Options at ${width} px`).toBe(344);
      expect(before.width - main.width).toBeCloseTo(344, 0);
      expect(Math.round(main.x + main.width), `report beside Options at ${width} px`).toBe(Math.round(box.x));
    }
    expect(await pageScrollWidth(page)).toBeLessThanOrEqual(width);
    await options.getByRole("button", { name: "Close options", exact: true }).click();
    await expect(optionsButton(page)).toBeFocused();
  }
});

test("search narrows the presets, and the switcher and arrow keys follow the list", async ({ page }) => {
  const firstTitle = savedEntry(reportPresetOrder[0]).result.document.title;
  await page.goto(reportPresetPath(reportPresetOrder[0]));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(firstTitle);
  const switcher = page.getByRole("navigation", { name: "Preset navigation" });
  await expect(switcher).toContainText(scenario(reportPresetOrder[0]).title);
  // The sample opens the display order, so there is nothing before it.
  expect(reportPresetOrder[0]).toBe("field-ops-1");
  await expect(switcher.getByRole("button", { name: "Previous preset" })).toBeDisabled();

  // Next opens the second preset in list order, like clicking it in the rail.
  const second = scenario(reportPresetOrder[1]);
  await switcher.getByRole("button", { name: "Next preset" }).click();
  await expect(page).toHaveURL(new RegExp(`report=${second.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(savedEntry(second.id).result.document.title);
  await expect(rail(page).getByRole("button", { name: second.title, exact: true })).toHaveAttribute("aria-pressed", "true");
  await openOptions(page, "Request");
  await expect(panel(page).locator(".report-side-question")).toHaveText(second.question);
  await panel(page).getByRole("button", { name: "Close options", exact: true }).click();
  // ← from the page goes back; it is ignored while typing in the search box.
  await page.locator("body").click({ position: { x: 1400, y: 20 } });
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(firstTitle);

  const search = rail(page).getByRole("searchbox", { name: "Search presets" });
  await search.fill("FP&A");
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(firstTitle);
  await expect(presetList(page).getByRole("heading")).toHaveCount(0);
  await expect(presetList(page).getByRole("button")).toHaveCount(3);
  // The open preset is not in the filtered list, so the switcher cannot step from it.
  await expect(switcher.getByRole("button", { name: "Next preset" })).toBeDisabled();
  await presetList(page).getByRole("button").first().click();
  await expect(switcher.getByRole("button", { name: "Previous preset" })).toBeDisabled();
  await switcher.getByRole("button", { name: "Next preset" }).click();
  await switcher.getByRole("button", { name: "Next preset" }).click();
  // The filtered list keeps the display order, so the last FP&A preset there is the last one listed.
  await expect(page).toHaveURL(new RegExp(`report=${reportPresetOrder.filter((id) => id.startsWith("fpa-")).at(-1)}`));
  await expect(switcher.getByRole("button", { name: "Next preset" })).toBeDisabled();

  await search.fill("no such preset");
  await expect(rail(page).getByRole("status")).toHaveText("No preset matches “no such preset”.");
  await search.fill("");
  await expect(presetList(page).getByRole("button")).toHaveCount(17);
});

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const formalTitle = "Generated report kept in page history";

function formalDocument(): Doc {
  const document = sample();
  document.report_id = "report.restored.e2e";
  document.title = formalTitle;
  return document;
}

function eventStream(events: Doc[]) {
  return events.map((event) => `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

/** `delayMs` holds the answer back, so the strip above the report has a real time to show. */
async function mockFormalReport(page: Page, document = formalDocument(), delayMs = 0) {
  const bodies: string[] = [];
  await page.route("**/api/service/report-generations/*/usage", (route) => route.fulfill({
    json: { provider: null, model: null, input_tokens: 0, output_tokens: 0, reasoning_tokens: null, model_calls: 0, estimated_cost_usd: 0 },
  }));
  await page.route("**/api/service/report-generations/stream", async (route) => {
    const raw = route.request().postData() ?? "";
    bodies.push(raw);
    const request = JSON.parse(raw);
    if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
    const shell = { contract_version: request.contract_version, request_id: request.request_id, run_id: `run_report_restored_${bodies.length}`, stage: "complete" };
    await route.fulfill({
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
      body: eventStream([
        { ...shell, event: "started", sequence: 0, stage: "authoring" },
        { ...shell, event: "completed", sequence: 1, report: document, answer: "A checked answer for chat." },
      ]),
    });
  });
  return bodies;
}

test("History reopens a formally generated report and the preset tabs keep keyboard navigation", async ({ page }) => {
  await mockFormalReport(page);
  await page.goto(reportPresetPath());
  await historyTab(page).click();
  await expect(rail(page)).toContainText("No generation history yet");
  await presetsTab(page).focus();
  await page.keyboard.press("ArrowRight");
  await expect(historyTab(page)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(presetsTab(page)).toBeFocused();
  await page.keyboard.press("Space");
  // Signing in takes one more request; clicking before it finishes can scroll and fold the composer.
  await expect(generateButton(page)).toBeEnabled();
  await generateButton(page).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(formalTitle);
  await presetList(page).getByRole("button").nth(1).click();
  await expect(page.getByRole("heading", { level: 1 })).not.toHaveText(formalTitle);
  await historyTab(page).click();
  const history = rail(page).locator(".chat-history-list .chat-history-entry");
  await expect(history).toHaveCount(1);
  await history.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(formalTitle);
});

test("Report generation tools follow the interface language", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "zh" })));
  await mockFormalReport(page);
  await page.goto(reportPresetPath());
  const zhComposer = composer(page);
  await expect(zhComposer.getByRole("textbox", { name: "问题" })).toHaveAttribute("placeholder", "提一个问题，或直接点“生成”再跑一次这个预设");
  await expect(zhComposer.getByRole("button", { name: "粘贴请求" })).toHaveCount(0);
  await zhComposer.getByRole("button", { name: "选项", exact: true }).click();
  await expect(panel(page).getByRole("region", { name: "运行设置", exact: true }).getByRole("button", { name: "粘贴请求" })).toBeVisible();
  await zhComposer.getByRole("button", { name: "生成", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(formalTitle);
  await expect(zhComposer.locator(".report-generate-status")).toContainText("完成");
  await expect(page.getByRole("complementary", { name: "预设与历史库" }).getByRole("button", { name: "历史", exact: true })).toBeVisible();
});

const largeIdRequest = '{"question":"q","locale":"en","data":{"order_id":1844674407370955161}}';
const largeId = "1844674407370955161";

async function openRequestJson(page: Page) {
  if (await panel(page).isVisible()) await panel(page).getByRole("tab", { name: "Request", exact: true }).click();
  else await openOptions(page, "Request");
  await panel(page).getByRole("button", { name: "Show more" }).click();
  await panel(page).getByText("Request as JSON").click();
}

test("a pasted integer past 2^53 - 1 keeps its digits in the request, copy, resend and History", async ({ page }) => {
  const bodies = await mockFormalReport(page);
  await page.goto("/playground/flow/report");
  await usePasteBox(page);
  await pasteBox(page).fill(largeIdRequest);
  await expect(generateButton(page)).toBeEnabled();
  await generateButton(page).click();
  expect(bodies[0]).toContain(largeId);
  await openRequestJson(page);
  await expect(panel(page).locator(".report-request-json pre")).toContainText(largeId);
  await pasteBox(page).fill("");
  await panel(page).getByRole("button", { name: "Edit a copy in the paste box" }).click();
  await expect(pasteBox(page)).toHaveValue(new RegExp(largeId));
  await generateButton(page).click();
  expect(bodies[1]).toContain(largeId);
  await presetList(page).getByRole("button").nth(1).click();
  await historyTab(page).click();
  await rail(page).locator(".chat-history-list .chat-history-entry").last().click();
  await openRequestJson(page);
  await expect(panel(page).locator(".report-request-json pre")).toContainText(largeId);
});

function partialDocument(count: number): Doc {
  const document = formalDocument();
  const create = document.body.messages[0].createSurface;
  const byId: Record<string, Doc> = Object.fromEntries(create.components.map((component: Doc) => [component.id, component]));
  byId.root.children = byId.root.children.slice(0, count);
  const keep = new Set<string>();
  const walk = (id: string) => {
    if (keep.has(id) || !byId[id]) return;
    keep.add(id);
    for (const child of Array.isArray(byId[id].children) ? byId[id].children : []) walk(child);
  };
  walk("root");
  create.components = create.components.filter((component: Doc) => keep.has(component.id));
  document.sections = document.sections.slice(0, count);
  return document;
}

type StreamControl = { send: (events: Doc[]) => Promise<void> };

async function controlFormalStream(page: Page): Promise<StreamControl> {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    const state: { controller: ReadableStreamDefaultController<Uint8Array> | null; request: Record<string, unknown> | null; sequence: number } = { controller: null, request: null, sequence: 0 };
    (window as unknown as { __formalReportStream: typeof state }).__formalReportStream = state;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (!url.includes("/api/service/report-generations/stream")) return original(input, init);
      state.request = JSON.parse(String(init?.body));
      const body = new ReadableStream<Uint8Array>({ start(controller) { state.controller = controller; } });
      init?.signal?.addEventListener("abort", () => state.controller?.error(new DOMException("Aborted", "AbortError")), { once: true });
      return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    };
  });
  return {
    send: async (events) => {
      await page.waitForFunction(() => (window as unknown as { __formalReportStream: { controller: unknown } }).__formalReportStream.controller !== null);
      await page.evaluate((items) => {
        const state = (window as unknown as { __formalReportStream: { controller: ReadableStreamDefaultController<Uint8Array>; request: Record<string, unknown>; sequence: number } }).__formalReportStream;
        for (const item of items) {
          const event = {
            contract_version: state.request.contract_version,
            request_id: state.request.request_id,
            run_id: "run_report_stream_restored",
            sequence: state.sequence++,
            stage: item.stage ?? "streaming",
            ...item,
          };
          state.controller.enqueue(new TextEncoder().encode(`event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`));
        }
      }, events);
    },
  };
}

const bodyHeadings = (page: Page) => page.locator(".report-body").getByRole("heading", { level: 2 });

for (const width of [390, 1440]) {
  test(`while a run goes, Generate is Stop and one line above the box shows the step with the time on the right at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const stream = await controlFormalStream(page);
    await page.goto(reportPresetPath());
    await expect(generateButton(page)).toBeEnabled();
    const sendBox = (await generateButton(page).boundingBox())!;
    await generateButton(page).click();
    await stream.send([{ event: "started", stage: "authoring" }, { event: "progress", report: partialDocument(1), answer: "Draft", sections_written: 1 }]);
    await expect(bodyHeadings(page)).toHaveCount(1);
    // Generate itself is Stop: the same place and size, focused, and no separate Cancel.
    const stop = composer(page).getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeFocused();
    const stopBox = (await stop.boundingBox())!;
    for (const key of ["x", "y", "width", "height"] as const) expect(stopBox[key]).toBeCloseTo(sendBox[key], 0);
    await expect(generateButton(page)).toHaveCount(0);
    await expect(composer(page).getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);

    // One line above the box: the step on the left, the sections and seconds on the right.
    const box = page.locator(".report-composer");
    const line = composer(page).locator(".composer-line");
    const status = line.locator(".report-generate-status");
    const timer = line.locator(".composer-timer");
    const step = "The generation service is writing and checking the report with the offline engine.";
    await expect(status).toHaveText(step);
    await expect(status).toHaveAttribute("title", step);
    await expect(timer).toHaveText(/^1 section written · \d+ s$/);
    await expect(box.locator(".report-generate-status, .run-settings-note, .composer-timer")).toHaveCount(0);
    const boxBox = (await box.boundingBox())!;
    const lineBox = (await line.boundingBox())!;
    const statusBox = (await status.boundingBox())!;
    const timerBox = (await timer.boundingBox())!;
    expect(lineBox.y + lineBox.height).toBeLessThanOrEqual(boxBox.y + 0.5);
    expect(Math.round(statusBox.height)).toBe(20);
    expect(Math.round(timerBox.height)).toBe(20);
    expect(Math.abs(statusBox.y - timerBox.y)).toBeLessThanOrEqual(1);
    expect(statusBox.x + statusBox.width).toBeLessThanOrEqual(timerBox.x);
    expect(timerBox.x + timerBox.width).toBeCloseTo(boxBox.x + boxBox.width - 16, 0);
    // On a phone the step does not fit beside the time: it ends in an ellipsis, still one line.
    expect(await status.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(width === 390);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    // Enter on the focused Stop cancels; the button is Generate again and keeps focus.
    await page.keyboard.press("Enter");
    await expect(status).toHaveText("Stopped after 1 section was written. The unfinished report was not kept; the earlier report is back on screen.");
    await expect(timer).toHaveCount(0);
    await expect(generateButton(page)).toBeFocused();
    expect(Math.round((await status.boundingBox())!.height)).toBe(20);
  });
}

test("the strip above a report says where the material came from, how long the run took and which model wrote it", async ({ page }) => {
  await mockFormalReport(page, { ...formalDocument(), sources: [{ id: "sample-data", label: "Illustrative sample data", mock: true }] }, 300);
  const facts = page.locator("dl.run-facts");
  // A hand-written preset: its request carried the data, no model and no run.
  await page.goto(reportPresetPath());
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(sampleTitle);
  await expect(facts.locator("dt")).toHaveText(["Input", "Run total", "Model"]);
  await expect(facts.locator("dd")).toHaveText(["Provided materials", "—", "No model"]);
  await expect(facts.locator("small")).toHaveText(["Answer or data in the request", "Written by hand", "Saved result"]);
  // A preset a model wrote: the time recorded when it was made.
  const modelPreset = savedEntry("portfolio-1");
  await presetList(page).getByRole("button", { name: scenario("portfolio-1").title, exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(modelPreset.result.document.title);
  await expect(facts.locator("dd")).toHaveText(["Provided materials", modelPreset.timing.totalMs === null ? "—" : `${modelPreset.timing.totalMs} ms`, modelPreset.model]);
  await expect(facts.locator("small")).toHaveText(["Answer or data in the request", "Recorded when the preset was made", "Saved result"]);
  // A question sent alone: sample data, the time the browser saw, the engine that wrote it.
  await rail(page).getByRole("button", { name: "New report", exact: true }).click();
  await expect(facts).toHaveCount(0);
  await questionBox(page).fill("How did our regions sell this week?");
  await generateButton(page).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(formalTitle);
  await expect(facts.locator("dt")).toHaveText(["Input", "Observed total", "Model"]);
  await expect(facts.locator("dd")).toHaveText(["Sample data", /^\d+ ms$/, "Engine (offline)"]);
  await expect(facts.locator("small")).toHaveText(["Illustrative, not real data", "Browser to final event", "Complete"]);
  expect(Number((await facts.locator("dd").nth(1).textContent())!.replace(" ms", ""))).toBeGreaterThanOrEqual(300);
  const elapsed = (await facts.locator("dd").nth(1).textContent())!;
  await page.setViewportSize({ width: 390, height: 844 });
  const completedSummary = page.getByRole("button", { name: "Run summary", exact: true });
  await expect(completedSummary).toHaveAttribute("aria-expanded", "false");
  const summaryStatus = completedSummary.getByRole("status");
  await expect(summaryStatus).toContainText(elapsed);
  await completedSummary.click();
  await expect(facts.locator("dd").nth(1)).toHaveText(elapsed);
  expect(await facts.locator("dd").nth(1).evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Reopened from History after a reload: the record keeps no timing, so none is made up.
  await page.reload();
  await historyTab(page).click();
  await rail(page).locator(".chat-history-list .chat-history-entry").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(formalTitle);
  await expect(facts.locator("dd")).toHaveText(["Sample data", "—", "Engine (offline)"]);
  await expect(facts.locator("small")).toHaveText(["Illustrative, not real data", "History records keep no timing", "Complete"]);
  // At the same viewport, opening Options makes the actual result column narrow enough
  // to fold. The decision follows that measured column, not the window's width.
  const summaryColumn = page.locator('[class~="@container/run-summary"]');
  const columnWidth = async () => (await summaryColumn.boundingBox())!.width;
  await page.setViewportSize({ width: 1201, height: 1000 });
  expect(await columnWidth()).toBeGreaterThan(680);
  await openOptions(page);
  expect(await columnWidth()).toBeLessThanOrEqual(680);
  const summary = page.getByRole("button", { name: "Run summary", exact: true });
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(summary).toContainText("Engine (offline)");
  await expect(facts).toBeHidden();
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(facts).toBeVisible();
  await expect(facts.locator("dt")).toHaveText(["Input", "Observed total", "Model"]);
  await expect(facts.locator("dd")).toHaveText(["Sample data", "—", "Engine (offline)"]);
  for (const label of await facts.locator("dt").all()) expect((await label.boundingBox())!.width).toBeGreaterThan(20);
  await summary.click();
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await expect(facts).toBeHidden();
  // The wider column shows everything, then becoming narrow again keeps the folded choice.
  await panel(page).getByRole("button", { name: "Close options", exact: true }).click();
  expect(await columnWidth()).toBeGreaterThan(680);
  await expect(summary).toHaveCount(0);
  await expect(facts).toBeVisible();
  await openOptions(page);
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await summary.click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  expect(await columnWidth()).toBeGreaterThan(680);
  await expect(summary).toHaveCount(0);
  await expect(facts).toBeVisible();
  await page.setViewportSize({ width: 1201, height: 1000 });
  expect(await columnWidth()).toBeLessThanOrEqual(680);
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(facts).toBeVisible();
  // Even above the phone viewport breakpoint a narrow report retains its compact summary.
  for (const width of [901, 681, 390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await columnWidth()).toBeLessThanOrEqual(680);
    await expect(summary).toHaveAttribute("aria-expanded", "true");
    expect(await pageScrollWidth(page)).toBeLessThanOrEqual(width);
  }
  // With the Report's 16 px side padding these viewports straddle the actual 680 px column.
  await page.setViewportSize({ width: 712, height: 844 });
  expect(await columnWidth()).toBeCloseTo(680, 0);
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await page.setViewportSize({ width: 713, height: 844 });
  expect(await columnWidth()).toBeCloseTo(681, 0);
  await expect(summary).toHaveCount(0);
  await expect(facts).toBeVisible();
});

for (const width of [320, 390, 680, 901, 1440]) {
  test(`a blocking note opens Run settings from a folded Report composer and keeps its focus on close at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    let failing = true;
    await page.route("**/api/service/models", (route) => failing
      ? route.fulfill({ status: 503, body: "unavailable" })
      : route.fulfill({ json: { engine: "offline", models: [], defaults: { widget: null, report: null } } }));
    await page.goto(reportPresetPath());
    const note = composer(page).locator(".run-settings-note");
    const openSettings = note.getByRole("button", { name: "Generation service is not ready. Details are in Options.", exact: true });
    await expect(openSettings).toBeVisible();
    await expect(composer(page).locator(".composer-model-note")).toHaveCount(0);
    const question = "Keep this question while the Report settings recover.";
    await questionBox(page).fill(question);
    await page.mouse.move(width / 2, 200);
    await page.mouse.wheel(0, 160);
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(80);
    await expect(page.locator(".report-composer-folded")).toHaveCount(0);
    await page.getByRole("heading", { level: 1 }).click();
    await page.mouse.move(width / 2, 200);
    await page.mouse.wheel(0, 400);
    const folded = page.locator(".report-composer-folded");
    await expect(folded).toBeVisible();
    await openSettings.click();
    const sheet = page.getByRole(width <= 1200 ? "dialog" : "complementary", { name: "Options", exact: true });
    await expect(sheet.getByRole("tab", { name: "Run", exact: true })).toHaveAttribute("aria-selected", "true");
    await sheet.getByRole("tab", { name: "Request", exact: true }).click();
    await sheet.getByRole("button", { name: "Close options", exact: true }).click();
    await expect(openSettings).toBeFocused();
    await expect(openSettings).toBeInViewport();
    await expect(folded).toBeVisible();
    // A blocking note always opens the tab where the problem can be fixed, even if the
    // reader last used Request; the folded composer has no Options icon to focus instead.
    await openSettings.click();
    await expect(sheet.getByRole("tab", { name: "Run", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(sheet.getByRole("region", { name: "Run settings", exact: true })).toBeVisible();
    if (width <= 1200) await page.keyboard.press("Escape");
    else await sheet.getByRole("button", { name: "Close options", exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await expect(openSettings).toBeFocused();
    await expect(folded).toBeVisible();
    // A successful retry removes the note that opened the sheet. The Options icon is also
    // unmounted while folded, so close returns to the folded input and unfolds it on focus.
    await openSettings.click();
    failing = false;
    await sheet.getByRole("region", { name: "Run settings", exact: true }).getByRole("button", { name: "Retry", exact: true }).click();
    await expect(note).toBeEmpty();
    await sheet.getByRole("button", { name: "Close options", exact: true }).click();
    await expect(questionBox(page)).toBeFocused();
    await expect(questionBox(page)).toBeInViewport();
    await expect(questionBox(page)).toHaveValue(question);
  });
}

test("reduced motion skips streamed section effects", async ({ page }) => {
  const stream = await controlFormalStream(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(reportPresetPath());
  await generateButton(page).click();
  await stream.send([{ event: "started", stage: "authoring" }, { event: "progress", report: partialDocument(1), answer: "Draft", sections_written: 1 }]);
  await expect(bodyHeadings(page)).toHaveCount(1);
  await stream.send([{ event: "progress", report: partialDocument(2), answer: "Draft", sections_written: 2 }]);
  await expect(bodyHeadings(page)).toHaveCount(2);
  expect(await page.locator(".report-body .a2ui-surface").evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
});

for (const width of [390, 1440]) {
  test(`a streamed section keeps the reader's text in place at ${width}px`, async ({ page }) => {
    const stream = await controlFormalStream(page);
    await page.setViewportSize({ width, height: 900 });
    await page.goto(reportPresetPath());
    await generateButton(page).click();
    await stream.send([{ event: "started", stage: "authoring" }, { event: "progress", report: partialDocument(2), answer: "Draft", sections_written: 2 }]);
    await expect(bodyHeadings(page)).toHaveCount(2);
    const second = bodyHeadings(page).nth(1);
    await second.evaluate((element) => element.setAttribute("data-stream-identity", "retained"));
    await expect.poll(() => page.locator(".report-body .a2ui-surface").evaluate((element) => element.getAnimations({ subtree: true }).length)).toBe(0);
    await scrollPage(page, await second.evaluate((element) => element.getBoundingClientRect().top + window.scrollY - 200));
    expect(await toc(page).evaluate((element) => element.getBoundingClientRect().bottom)).toBeLessThan(0);
    const before = await second.evaluate((element) => element.getBoundingClientRect().top);
    await stream.send([{ event: "progress", report: partialDocument(3), answer: "Draft", sections_written: 3 }]);
    await expect(bodyHeadings(page)).toHaveCount(3);
    await expect(second).toHaveAttribute("data-stream-identity", "retained");
    await expect.poll(() => second.evaluate((element) => element.getBoundingClientRect().top)).toBeCloseTo(before, 0);
  });
}

test("a large integer remains exact while a pasted Report request is streaming", async ({ page }) => {
  const stream = await controlFormalStream(page);
  await page.goto("/playground/flow/report");
  await usePasteBox(page);
  await pasteBox(page).fill(largeIdRequest);
  await generateButton(page).click();
  await stream.send([{ event: "started", stage: "authoring" }, { event: "progress", report: partialDocument(1), answer: "Draft", sections_written: 1 }]);
  await expect(bodyHeadings(page)).toHaveCount(1);
  await openRequestJson(page);
  await expect(panel(page).locator(".report-request-json pre")).toContainText(largeId);
  await panel(page).getByRole("button", { name: "Edit a copy in the paste box" }).click();
  await expect(pasteBox(page)).toHaveValue(new RegExp(largeId));
  await stream.send([{ event: "completed", stage: "complete", report: formalDocument(), answer: "Checked" }]);
  await expect(composer(page).locator(".report-generate-status")).toContainText("Done");
  await expect(panel(page).locator(".report-request-json pre")).toContainText(largeId);
});

function solidPng(width: number, height: number): Buffer {
  const chunk = (kind: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(kind, "ascii"), data]);
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const check = Buffer.alloc(4); check.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, check]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header.writeUInt8(8, 8); header.writeUInt8(2, 9);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(width * 3, 0xd8)]);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0)),
  ]);
}

const nativePages = {
  compose: { widthField: "width_dp", widths: [395, 411, 820], contentHeight: 2200 },
  swiftui: { widthField: "width_pt", widths: [370], contentHeight: 2169.5 },
} as const;
const rendererButton = (page: Page, label: string) => page.getByRole("group", { name: "Preview renderer" }).getByRole("button", { name: label, exact: true });
const nativeImages = (page: Page, label: string) => page.getByRole("img", { name: new RegExp(`Read-only ${label} rendering of the whole report on`) });

async function serveNativePages(page: Page) {
  const sent: Array<{ renderer: "compose" | "swiftui"; body: Doc }> = [];
  await page.route("**/api/preview/capabilities", (route) => route.fulfill({ headers: corsHeaders, json: { swiftui: true } }));
  for (const renderer of ["compose", "swiftui"] as const) {
    await page.route(`**/api/preview/${renderer}/render`, async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
      const body = route.request().postDataJSON();
      sent.push({ renderer, body });
      const pageSpec = nativePages[renderer];
      const width = Number(body[pageSpec.widthField]);
      const height = Math.ceil(pageSpec.contentHeight) * 2;
      await route.fulfill({
        status: 200,
        headers: {
          ...corsHeaders,
          "Content-Type": "image/png",
          "Access-Control-Expose-Headers": "X-LittlePress-Preview-Width,X-LittlePress-Preview-Height,X-LittlePress-Preview-Diagnostics,X-LittlePress-Preview-Density,X-LittlePress-Preview-Content-Height",
          "X-LittlePress-Preview-Width": String(width * 2),
          "X-LittlePress-Preview-Height": String(height),
          "X-LittlePress-Preview-Density": "2",
          "X-LittlePress-Preview-Diagnostics": "[]",
          "X-LittlePress-Preview-Content-Height": String(pageSpec.contentHeight),
        },
        body: solidPng(width * 2, height),
      });
    });
  }
  return sent;
}

async function openGeneratedReport(page: Page) {
  await mockFormalReport(page);
  await page.goto(reportPresetPath());
  await generateButton(page).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(formalTitle);
}

test("Compose and SwiftUI render a formally generated report as whole-page images", async ({ page }) => {
  const sent = await serveNativePages(page);
  await openGeneratedReport(page);
  for (const [renderer, label] of [["compose", "Compose"], ["swiftui", "SwiftUI"]] as const) {
    await rendererButton(page, label).click();
    const images = nativeImages(page, label);
    await expect(images).toHaveCount(nativePages[renderer].widths.length);
    const requests = sent.filter((entry) => entry.renderer === renderer);
    expect(requests).toHaveLength(nativePages[renderer].widths.length);
    expect(requests.every((entry) => entry.body.fit_content === true)).toBe(true);
    expect((await images.first().boundingBox())!.height).toBeGreaterThan(500);
    await images.last().evaluate((element) => element.scrollIntoView({ block: "end" }));
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await page.evaluate(() => window.scrollTo(0, 0));
  }
  await rendererButton(page, "Web").click();
  await expect(page.locator(".report-body").getByRole("heading", { level: 2 })).toHaveCount(sectionTitles.length);
});

test("Report native previews explain an offline worker and keep retry available", async ({ page }) => {
  await mockFormalReport(page);
  await page.route("**/api/preview/capabilities", (route) => route.fulfill({ headers: corsHeaders, json: { swiftui: true } }));
  for (const [renderer, detail] of [
    ["compose", "Compose preview worker is offline. Start the JVM preview worker."],
    ["swiftui", "SwiftUI preview worker is offline. Start the Mac Catalyst preview worker on this Mac."],
  ] as const) {
    await page.route(`**/api/preview/${renderer}/render`, (route) => route.fulfill({ status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ detail }) }));
  }
  await page.goto(reportPresetPath());
  await generateButton(page).click();
  await rendererButton(page, "Compose").click();
  await expect(page.getByRole("alert").first()).toContainText("Start the JVM preview worker.");
  await expect(page.getByRole("button", { name: "Refresh Pixel 10 Pro preview" })).toBeEnabled();
  await rendererButton(page, "SwiftUI").click();
  await expect(page.getByRole("alert")).toContainText("Start the Mac Catalyst preview worker on this Mac.");
});

// Sign-in is off in this file, so the reader has SwiftUI; this deployment just has no Mac host.
test("where this studio draws no SwiftUI previews, the SwiftUI tab says what it needs", async ({ page }) => {
  await page.route("**/api/preview/capabilities", (route) => route.fulfill({ headers: corsHeaders, json: { swiftui: false } }));
  const rendered: string[] = [];
  await page.route("**/api/preview/swiftui/render", (route) => { rendered.push(route.request().method()); return route.abort(); });
  await openGeneratedReport(page);
  await rendererButton(page, "SwiftUI").click();
  const notice = page.getByRole("status").filter({ hasText: "SwiftUI previews are drawn only when Playground runs on a Mac with local native previews turned on." });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("link")).toHaveCount(0);
  expect(rendered).toEqual([]);
  await rendererButton(page, "Web").click();
  await expect(page.locator(".report-body").getByRole("heading", { level: 2 })).toHaveCount(sectionTitles.length);
});

test("at 390 px Report native images fit and renderer switches remain easy to tap", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await serveNativePages(page);
  await openGeneratedReport(page);
  await rendererButton(page, "Compose").click();
  const images = nativeImages(page, "Compose");
  await expect(images).toHaveCount(3);
  for (const box of await images.evaluateAll((elements) => elements.map((element) => element.getBoundingClientRect()))) {
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  }
  expect(await pageScrollWidth(page)).toBeLessThanOrEqual(390);
  for (const label of ["Web", "Compose", "SwiftUI"]) expect((await rendererButton(page, label).boundingBox())!.height).toBeGreaterThanOrEqual(44);
});
