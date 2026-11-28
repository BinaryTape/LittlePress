import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";
import { openWidgetPreset } from "./openPreset";

type Doc = Record<string, any>;
const catalog = JSON.parse(readFileSync(new URL("../../public/presets/chat-widget/catalog.json", import.meta.url), "utf8"));
const formFixture = JSON.parse(readFileSync(new URL("../../../../ui-foundation/surface/contracts/fixtures/renderer/form-controls.json", import.meta.url), "utf8"));
const entry = (id: string) => catalog.entries.find((item: Doc) => item.scenarioId === id);
const scenario = (id: string) => catalog.scenarios.find((item: Doc) => item.id === id);
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const transportPng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n6sAAAAASUVORK5CYII=", "base64");
const composeCanvases = {
  "pixel-10-pro": { width: 1280, height: 2856, density: "3" },
  "pixel-11-pro-fold-folded": { width: 1080, height: 2342, density: "2.4375" },
  "pixel-11-pro-fold-unfolded": { width: 2076, height: 2152, density: "2.4375" },
} as const;

function widgetArtifact(body: Doc, scenarioId = "flight-status", suffix = "restored") {
  const source = entry(scenarioId).artifact;
  return {
    contract_version: body.contract_version,
    artifact_id: `artifact_widget_${suffix}`,
    request_id: body.request_id,
    run_id: `run_widget_${suffix}`,
    surface_id: source.messages[0].createSurface.surfaceId,
    revision: 0,
    protocol: structuredClone(source.protocol),
    catalog: source.catalog,
    messages: structuredClone(source.messages),
    source: { id: "littlepress", version: "test" },
  };
}

function eventStream(events: Doc[]) {
  return events.map((event) => `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

async function fulfillWidget(route: Route, scenarioId = "flight-status", suffix = "restored") {
  const body = route.request().postDataJSON();
  const artifact = widgetArtifact(body, scenarioId, suffix);
  const shell = { contract_version: body.contract_version, request_id: body.request_id, run_id: artifact.run_id, stage: "complete" };
  await route.fulfill({
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
    body: eventStream([{ ...shell, event: "started", sequence: 0, stage: "authoring" }, { ...shell, event: "completed", sequence: 1, artifact }]),
  });
}

function composePreviewHeaders(body: { device_profile: keyof typeof composeCanvases }) {
  const canvas = composeCanvases[body.device_profile];
  return {
    ...corsHeaders,
    "Content-Type": "image/png",
    "Access-Control-Expose-Headers": "X-LittlePress-Preview-Width,X-LittlePress-Preview-Height,X-LittlePress-Preview-Diagnostics,X-LittlePress-Preview-Density",
    "X-LittlePress-Preview-Width": String(canvas.width),
    "X-LittlePress-Preview-Height": String(canvas.height),
    "X-LittlePress-Preview-Density": canvas.density,
    "X-LittlePress-Preview-Diagnostics": "[]",
  };
}

async function serveFormPreset(page: Page) {
  const body = structuredClone(catalog);
  const workshop = body.entries.find((item: Doc) => item.scenarioId === "workshop-registration");
  workshop.artifact.messages = formFixture.messages;
  await page.route("**/presets/chat-widget/catalog.json", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(body) }));
}

test.beforeEach(async ({ page }) => {
  await page.route("**/api/service/models", (route) => route.fulfill({
    json: { engine: "offline", models: [], defaults: { widget: null, report: null } },
  }));
});

test("saved Widget presets open without starting generation", async ({ page }) => {
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") posts += 1;
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Preset navigation" })).toBeVisible();
  await page.getByRole("button", { name: "Restaurant booking", exact: true }).click();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  expect(posts).toBe(0);
});

test("a stale debug preference cannot restore the retired generation path", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("littlepress.playground.widget-generation-mode", "debug");
  });
  await page.goto("/playground/flow/chat-widget");
  await expect(page.getByRole("combobox", { name: "Generation mode" })).toHaveCount(0);
  // The formal path with the offline engine: the model's place in the composer row says so.
  await expect(page.locator(".chat-composer").getByText("Offline engine", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() =>
    localStorage.getItem("littlepress.playground.widget-generation-mode"))).toBeNull();
});

test("Widget options keep materials and footprint controls", async ({ page }) => {
  await page.goto("/playground/flow/chat-widget");
  // Closed by default. The composer holds the question with its example's key, the Options button,
  // the model and Run; the offline engine has no model to choose, so its place is a note, not a menu.
  await expect(page.locator("#options-panel")).toHaveCount(0);
  const composer = page.locator(".chat-composer");
  await expect(composer.getByRole("textbox")).toHaveCount(1);
  await expect(composer.getByRole("button")).toHaveCount(3);
  await expect(composer.getByRole("combobox")).toHaveCount(0);
  await expect(composer.getByText("Offline engine", { exact: true })).toBeVisible();
  const trigger = composer.getByRole("button", { name: "Options", exact: true });
  await expect(trigger).toHaveAttribute("aria-expanded", "false");
  await trigger.click();
  const options = page.getByRole("complementary", { name: "Options", exact: true });
  await expect(options.getByRole("heading", { level: 2, name: "Options", exact: true })).toBeVisible();
  await expect(options.getByRole("tab")).toHaveText(["Run", "Materials"]);
  // The model is not in Options. With the offline engine there is nothing else to set
  // before a run, so the Run settings block is not drawn at all (an empty heading would be noise).
  await expect(options.getByRole("combobox", { name: "Widget model" })).toHaveCount(0);
  await expect(options.getByRole("region", { name: "Run settings", exact: true })).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "LPML" })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Widget footprint" })).toBeVisible();
  await page.getByRole("tab", { name: "Materials", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Answer · optional" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Data · optional JSON" })).toBeVisible();
});

// --- The page opens on an empty start: one heading over an empty composer (decided 2026-10-23). ---

const emptyHeading = "What should the agent help with?";

for (const width of [390, 1440]) {
  test(`the Widget page opens on an empty start that sends nothing until a request is typed at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const bodies: Doc[] = [];
    await page.route("**/api/service/widget-generations/stream", async (route) => {
      bodies.push(route.request().postDataJSON());
      await fulfillWidget(route, "flight-status", "empty_start");
    });
    await page.goto("/playground/flow/chat-widget");
    const title = page.getByRole("heading", { level: 1 });
    await expect(title).toHaveText(emptyHeading);
    const box = page.getByRole("textbox", { name: "Ask LittlePress", exact: true });
    const run = page.getByRole("button", { name: "Run", exact: true });
    await expect(box).toHaveValue("");
    await expect(run).toBeDisabled();
    await expect(page.getByRole("navigation", { name: "Preset navigation" })).toHaveCount(0);
    await expect(page.locator(".chat-widget-host")).toHaveCount(0);
    // The heading sits above the composer and the page does not scroll sideways.
    const headingBox = (await title.boundingBox())!;
    expect(headingBox.y + headingBox.height).toBeLessThan((await page.locator(".chat-composer").boundingBox())!.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // Enter in the empty box sends nothing and keeps the empty start.
    await box.press("Enter");
    await expect(title).toHaveText(emptyHeading);
    await expect(page.getByRole("alert")).toHaveCount(0);
    // No preset is open, so ← and → have nothing to step through.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press("ArrowRight");
    await expect(title).toHaveText(emptyHeading);
    // No preset is highlighted in the rail (in the menu on a narrow window).
    const menu = page.getByRole("button", { name: "Expand navigation", exact: true });
    if (width <= 900) await menu.click();
    const presets = page.getByRole("navigation", { name: "Natural request presets" });
    await expect(presets.getByRole("button", { name: "Flight status", exact: true })).toHaveAttribute("aria-pressed", "false");
    await expect(presets.locator("[aria-pressed='true']")).toHaveCount(0);
    if (width <= 900) await page.keyboard.press("Escape");
    expect(bodies).toEqual([]);
    // A typed request runs as before.
    await box.fill("Is my flight to Lisbon on time?");
    await expect(run).toBeEnabled();
    await run.click();
    await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].question).toBe("Is my flight to Lisbon on time?");
  });
}

test("the Widget empty start follows the interface language", async ({ page }) => {
  await page.goto("/playground/flow/chat-widget?lang=zh-Hans");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("想让 Agent 帮你做什么？");
  await expect(page.getByRole("textbox", { name: "向 LittlePress 提问", exact: true })).toHaveValue("");
  await expect(page.getByRole("button", { name: "运行", exact: true })).toBeDisabled();
  await expect(page.locator(".composer-example")).toHaveText(`${widgetExampleZh}Tab填入`);
  await expect(page.getByRole("button", { name: "填入示例", exact: true })).toBeVisible();
});

// --- The empty box's example is ready to use: Tab, or its key (decided 2026-10-26). ---

const widgetExample = "Find a quiet restaurant for two tomorrow night and show me times I can book.";
const widgetExampleZh = "帮我找一家适合两个人明晚安静用餐的餐厅，并显示可预订的时间。";

test("Tab in the empty Widget box puts the example in it; Run then sends it", async ({ page }) => {
  const bodies: Doc[] = [];
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    bodies.push(route.request().postDataJSON());
    await fulfillWidget(route, "flight-status", "example");
  });
  await page.goto("/playground/flow/chat-widget");
  const box = page.getByRole("textbox", { name: "Ask LittlePress", exact: true });
  const run = page.getByRole("button", { name: "Run", exact: true });
  const example = page.locator(".chat-composer .composer-example");
  const use = page.getByRole("button", { name: "Use the example", exact: true });
  // The example is drawn once: the box keeps it as its placeholder for screen readers, unpainted.
  await expect(box).toHaveAttribute("placeholder", widgetExample);
  await expect(box).toHaveClass(/placeholder:text-transparent/);
  await expect(example).toHaveText(`${widgetExample}TabUse`);
  await expect(use.locator("kbd")).toBeVisible();
  await expect(use.getByText("Use", { exact: true })).toBeHidden();
  await expect(use).toHaveAttribute("tabindex", "-1");
  await expect(use).toHaveAttribute("aria-keyshortcuts", "Tab");
  // Shift + Tab leaves the box as usual and puts nothing in it.
  await box.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(box).not.toBeFocused();
  await expect(box).toHaveValue("");
  // Tab puts the example in the box; focus stays, with the caret after it.
  await box.focus();
  await page.keyboard.press("Tab");
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(widgetExample);
  expect(await box.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd])).toEqual([widgetExample.length, widgetExample.length]);
  await expect(example).toHaveCount(0);
  await expect(box).not.toHaveClass(/placeholder:text-transparent/);
  // Only filled, not sent: sending stays a press of its own.
  expect(bodies).toEqual([]);
  await expect(run).toBeEnabled();
  // With text in the box, Tab moves on as usual and leaves the text alone.
  await page.keyboard.press("Tab");
  await expect(box).not.toBeFocused();
  await expect(box).toHaveValue(widgetExample);
  await run.click();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  expect(bodies).toHaveLength(1);
  expect(bodies[0].question).toBe(widgetExample);
});

test("Enter in the Widget box sends; Shift + Enter makes a new line", async ({ page }) => {
  const bodies: Doc[] = [];
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    bodies.push(route.request().postDataJSON());
    await fulfillWidget(route, "flight-status", "enter");
  });
  await page.goto("/playground/flow/chat-widget");
  const box = page.getByRole("textbox", { name: "Ask LittlePress", exact: true });
  await expect(box).toHaveAttribute("enterkeyhint", "send");
  await box.focus();
  await page.keyboard.type("Is my flight to Lisbon on time?");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("It is TP 1350.");
  await expect(box).toHaveValue("Is my flight to Lisbon on time?\nIt is TP 1350.");
  expect(bodies).toEqual([]);
  await page.keyboard.press("Enter");
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  expect(bodies).toHaveLength(1);
  expect(bodies[0].question).toBe("Is my flight to Lisbon on time?\nIt is TP 1350.");
});

test("Enter while a Widget run is going does not start another", async ({ page }) => {
  const bodies: Doc[] = [];
  let finish = () => {};
  const held = new Promise<void>((resolve) => { finish = resolve; });
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    bodies.push(route.request().postDataJSON());
    await held;
    await fulfillWidget(route, "flight-status", "held");
  });
  await page.goto("/playground/flow/chat-widget");
  const box = page.getByRole("textbox", { name: "Ask LittlePress", exact: true });
  await box.fill("Is my flight to Lisbon on time?");
  await box.press("Enter");
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await box.press("Enter");
  await box.press("Enter");
  finish();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  expect(bodies).toHaveLength(1);
});

test("the example's key puts it in the Widget box and focuses the box", async ({ page }) => {
  await page.goto("/playground/flow/chat-widget");
  const box = page.getByRole("textbox", { name: "Ask LittlePress", exact: true });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.getByRole("button", { name: "Use the example", exact: true }).click();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(widgetExample);
  // Emptied again, the example comes back.
  await box.fill("");
  await expect(page.locator(".chat-composer .composer-example")).toBeVisible();
});

test.describe("on a touch screen", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("the Widget example ends in an underlined Use that fills the box and focuses it", async ({ page }) => {
    await page.goto("/playground/flow/chat-widget");
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true);
    const box = page.getByRole("textbox", { name: "Ask LittlePress", exact: true });
    const use = page.getByRole("button", { name: "Use the example", exact: true });
    await expect(use.getByText("Use", { exact: true })).toBeVisible();
    await expect(use.locator("kbd")).toBeHidden();
    // Text, not a chip: underlined, no border.
    expect(await use.evaluate((element) => [getComputedStyle(element).textDecorationLine, getComputedStyle(element).borderTopWidth])).toEqual(["underline", "0px"]);
    // Easy to hit: its reach goes past its drawn edge.
    const reach = await use.evaluate((element) => {
      const own = element.getBoundingClientRect();
      const before = getComputedStyle(element, "::before");
      return { height: own.height - parseFloat(before.top) - parseFloat(before.bottom) };
    });
    expect(reach.height).toBeGreaterThanOrEqual(44);
    // The wrapped example stays in the text box, above the row of buttons.
    const exampleBox = (await page.locator(".chat-composer .composer-example").boundingBox())!;
    const rowBox = (await page.locator(".chat-composer .composer-row").boundingBox())!;
    expect(exampleBox.y + exampleBox.height).toBeLessThanOrEqual(rowBox.y + 1);
    await use.tap();
    await expect(box).toBeFocused();
    await expect(box).toHaveValue(widgetExample);
    await expect(page.getByRole("button", { name: "Run", exact: true })).toBeEnabled();
  });
});

for (const width of [390, 1440]) {
  test(`New widget goes back to the empty start with focus in an empty box at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.route("**/api/service/widget-generations/stream", (route) => fulfillWidget(route, "flight-status", "new_widget"));
    const title = page.getByRole("heading", { level: 1 });
    const box = page.getByRole("textbox", { name: "Ask LittlePress", exact: true });
    const menu = page.getByRole("button", { name: "Expand navigation", exact: true });
    const newWidget = async () => {
      if (width <= 900) await menu.click();
      await page.getByRole("button", { name: "New widget", exact: true }).click();
      await expect(title).toHaveText(emptyHeading);
      await expect(box).toBeFocused();
      await expect(box).toHaveValue("");
      await expect(page.locator(".chat-widget-host")).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "Preset navigation" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Run", exact: true })).toBeDisabled();
    };
    await page.goto("/playground/flow/chat-widget");
    // From an open preset.
    await openWidgetPreset(page);
    await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
    await newWidget();
    if (width <= 900) await menu.click();
    await expect(page.getByRole("navigation", { name: "Natural request presets" }).locator("[aria-pressed='true']")).toHaveCount(0);
    if (width <= 900) await page.keyboard.press("Escape");
    // From a widget generated on this page.
    await box.fill("Is my flight to Lisbon on time?");
    await page.getByRole("button", { name: "Run", exact: true }).click();
    await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
    await newWidget();
  });
}

for (const width of [390, 1440]) {
  test(`Widget Options reflows the preview without page overflow at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/playground/flow/chat-widget");
    await openWidgetPreset(page);
    await expect(page.locator(".chat-widget-host")).toBeVisible();
    const workbench = page.locator(".chat-workbench");
    const before = (await workbench.boundingBox())!;
    const trigger = page.locator(".chat-composer").getByRole("button", { name: "Options", exact: true });
    await trigger.click();
    // A modal bottom sheet at 900 px and below, a 344 px column on the right above.
    const options = page.getByRole(width <= 900 ? "dialog" : "complementary", { name: "Options", exact: true });
    await expect(options).toBeVisible();
    const after = (await workbench.boundingBox())!;
    const box = (await options.boundingBox())!;
    if (width > 900) {
      expect(after.width).toBeLessThan(before.width);
      expect(Math.round(box.width)).toBe(344);
      expect(Math.round(box.x + box.width)).toBe(width);
    } else {
      await expect(options).toHaveAttribute("aria-modal", "true");
      // Measured once the sheet has finished sliding in.
      await expect.poll(async () => { const sheet = (await options.boundingBox())!; return Math.round(sheet.y + sheet.height); }).toBe(900);
    }
    await page.getByRole("group", { name: "Widget footprint" }).getByRole("button", { name: "Narrow", exact: true }).click();
    await expect(page.locator(".chat-widget-host")).toHaveClass(/footprint-narrow/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Close options", exact: true }).click();
    await expect(options).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
}

for (const [width, columns, minimum] of [[390, 3, "medium"], [1440, 3, "wide"]] as const) {
  test(`Widget grid respects ${minimum} cell width and ${columns} column limit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.route("**/api/service/widget-generations/stream", async (route) => {
      const body = route.request().postDataJSON();
      const artifact = widgetArtifact(body, "flight-status", `grid_${width}`);
      const create = artifact.messages[0].createSurface;
      create.components = [
        { id: "root", component: "LPGrid_Default", columns, gap: "sm", minItemWidth: minimum, children: ["first", "second", "third"] },
        ...["first", "second", "third"].map((id) => ({ id, component: "LPText_Default", role: "body", text: id })),
      ];
      const shell = { contract_version: body.contract_version, request_id: body.request_id, run_id: artifact.run_id, stage: "complete" };
      await route.fulfill({ status: 200, headers: { ...corsHeaders, "Content-Type": "text/event-stream" }, body: eventStream([{ ...shell, event: "completed", sequence: 0, artifact }]) });
    });
    await page.goto("/playground/flow/chat-widget");
    await openWidgetPreset(page);
    await page.getByRole("button", { name: "Run", exact: true }).click();
    const grid = page.locator(".a2ui-surface .lp-grid");
    await expect(grid).toBeVisible();
    const geometry = await grid.evaluate((element) => {
      const style = getComputedStyle(element);
      return { width: element.getBoundingClientRect().width, gap: parseFloat(style.columnGap), tracks: style.gridTemplateColumns.split(" ").map(Number.parseFloat) };
    });
    const minimumWidth = { medium: 160, wide: 240 }[minimum];
    const expected = Math.min(columns, Math.max(1, Math.floor((geometry.width + geometry.gap) / (minimumWidth + geometry.gap))));
    expect(geometry.tracks).toHaveLength(expected);
    expect(geometry.tracks.reduce((sum, value) => sum + value, 0) + geometry.gap * (expected - 1)).toBeLessThanOrEqual(geometry.width + 1);
  });
}

for (const width of [390, 1440]) {
  test(`Widget preset arrows handle rapid clicks, filtering and keyboard focus at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/playground/flow/chat-widget");
    // The first preset in the display order (presetOrder.ts).
    await openWidgetPreset(page, "Several account issues");
    const nav = page.getByRole("navigation", { name: "Preset navigation" });
    const next = nav.getByRole("button", { name: "Next preset" });
    const previous = nav.getByRole("button", { name: "Previous preset" });
    await expect(previous).toBeDisabled();
    await next.evaluate((button: HTMLButtonElement) => { button.click(); button.click(); button.click(); });
    await expect(nav).toContainText("Flight status");
    await previous.focus();
    await page.keyboard.press("Enter");
    await expect(nav).toContainText("Workshop registration");
    await expect(previous).toBeFocused();
    const open = page.getByRole("button", { name: "Expand navigation", exact: true });
    if (await open.isVisible()) await open.click();
    const search = page.getByRole("searchbox", { name: "Search presets" });
    await search.fill("Package");
    await page.getByRole("button", { name: "Package tracking", exact: true }).click();
    await expect(nav).toContainText("Package tracking");
    const bounds = await next.boundingBox();
    expect(bounds!.width).toBeGreaterThanOrEqual(44);
    expect(bounds!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test("editing a baked form does not mutate its cached preset source", async ({ page }) => {
  await serveFormPreset(page);
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: "Workshop registration", exact: true }).click();
  const note = page.getByRole("textbox", { name: "Your note", exact: true });
  await note.fill("Temporary input");
  const cachedSourceContainsDraft = await page.evaluate(async () => {
    const module = await import(/* @vite-ignore */ "/src/playground/flow/widget/chatWidgetPresetCatalog.ts") as { loadChatWidgetPresetCatalog: () => Promise<unknown> };
    return JSON.stringify(await module.loadChatWidgetPresetCatalog()).includes("Temporary input");
  });
  expect(cachedSourceContainsDraft).toBe(false);
  // Step away to the next preset and back.
  await page.getByRole("button", { name: "Next preset", exact: true }).click();
  await page.getByRole("button", { name: "Previous preset", exact: true }).click();
  await expect(note).toHaveValue("");
});

test("Widget form edits survive tab changes and validation reveals the invalid tab", async ({ page }) => {
  await serveFormPreset(page);
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: "Workshop registration", exact: true }).click();
  const note = page.getByRole("textbox", { name: "Your note", exact: true });
  await note.fill("Keep this note while I fix validation.");
  await page.getByRole("button", { name: "Register", exact: true }).click();
  const preferences = page.getByRole("tab", { name: "Preferences", exact: true });
  await expect(preferences).toHaveAttribute("aria-selected", "true");
  const accepted = page.getByRole("checkbox", { name: "Accept terms", exact: true });
  await expect(accepted).toBeFocused();
  await accepted.check();
  await page.getByRole("tab", { name: "Session", exact: true }).click();
  await expect(note).toHaveValue("Keep this note while I fix validation.");
});

test("changing preset text clears automatic material while explicit edits stay in the formal request", async ({ page }) => {
  const bodies: Doc[] = [];
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    bodies.push(route.request().postDataJSON());
    await fulfillWidget(route, "flight-status", `materials_${bodies.length}`);
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const question = page.getByRole("textbox", { name: "Ask LittlePress" });
  await question.fill("Summarize a different situation.");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  expect(bodies[0].question).toBe("Summarize a different situation.");
  expect(bodies[0].data ?? null).toBeNull();
  expect(bodies[0].allowed_actions ?? []).toEqual([]);

  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("tab", { name: "Materials", exact: true }).click();
  await page.getByRole("textbox", { name: "Answer · optional", exact: true }).fill("A manually checked answer.");
  await page.getByRole("textbox", { name: "Data · optional JSON", exact: true }).fill('{"manual_total":7}');
  await page.getByRole("textbox", { name: "Instructions · optional", exact: true }).fill("Keep the manual total.");
  await question.fill("Compare my supplied total.");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  expect(bodies[1]).toMatchObject({ question: "Compare my supplied total.", answer: "A manually checked answer.", data: { manual_total: 7 }, instructions: "Keep the manual total." });
  expect(bodies[1]).not.toHaveProperty("allowed_actions");
});

test("a late formal result from an abandoned Widget preset cannot replace the selected preset", async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => original(input, String(input).includes("/api/service/widget-generations/stream") ? { ...init, signal: undefined } : init);
  });
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  let calls = 0;
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    calls += 1;
    if (calls === 1) await blocked;
    await fulfillWidget(route, calls === 1 ? "flight-status" : "restaurant-booking", `late_${calls}`).catch(() => {});
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => calls).toBe(1);
  await page.getByRole("button", { name: "Next preset", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByText("Three dinner times are available", { exact: true })).toBeVisible();
  release();
  await page.waitForTimeout(150);
  await expect(page.getByText("Three dinner times are available", { exact: true })).toBeVisible();
  await expect(page.getByText("Boarding starts in 18 minutes", { exact: true })).toHaveCount(0);
});

test("a saved Widget action returns to the local Host without a service action request", async ({ page }) => {
  let actionPosts = 0;
  page.on("request", (request) => { if (/widget-generations\/.+\/actions/.test(request.url())) actionPosts += 1; });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Open boarding pass", exact: true }).click();
  await expect(page.getByText(/flight\.open_pass returned to the host/)).toContainText("widget.flight-status");
  expect(actionPosts).toBe(0);
});

async function prepareFormalWidget(page: Page) {
  await page.route("**/api/service/widget-generations/stream", (route) => fulfillWidget(route));
  await page.route("**/api/service/widget-generations/*/actions", async (route) => {
    const body = route.request().postDataJSON();
    await route.fulfill({ json: { status: "simulated", invocation_id: body.invocation_id, action_name: body.action_name, result: { opened: true, accepted: true, simulation: true } } });
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open boarding pass", exact: true })).toBeVisible();
}

test("Compose preview retries one failed device and stays inside a phone viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const attempts = new Map<string, number>();
  await page.route("**/api/preview/capabilities", (route) => route.fulfill({ json: { swiftui: true } }));
  await page.route("**/api/preview/compose/render", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
    const body = route.request().postDataJSON();
    // Adjacent saved presets can now be prefetched too; only the formal result below is retried.
    if (body.surface.source.id === "littlepress.playground.snapshot") {
      return route.fulfill({ status: 200, headers: composePreviewHeaders(body), body: transportPng });
    }
    expect(body.surface.artifact_id).toBe("artifact_widget_restored");
    const profile = body.device_profile as keyof typeof composeCanvases;
    attempts.set(profile, (attempts.get(profile) ?? 0) + 1);
    if (profile === "pixel-11-pro-fold-folded" && attempts.get(profile) === 1) {
      return route.fulfill({ status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ detail: "Compose preview worker is offline. Start the JVM preview worker." }) });
    }
    await route.fulfill({ status: 200, headers: composePreviewHeaders(body), body: transportPng });
  });
  await prepareFormalWidget(page);
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  const folded = page.getByTestId("compose-preview-pixel-11-pro-fold-folded");
  await expect(folded.getByRole("alert")).toContainText("Start the JVM preview worker.");
  await folded.getByRole("button", { name: "Refresh Pixel 11 Pro Fold · Folded preview" }).click();
  await expect(folded.getByRole("img", { name: /generated widget on Pixel 11 Pro Fold · Folded/ })).toBeVisible();
  await expect(page.getByRole("img", { name: /Read-only Compose rendering of the generated widget on/ })).toHaveCount(3);
  expect([...attempts.keys()].sort()).toEqual(Object.keys(composeCanvases).sort());
  const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.body.scrollWidth }));
  expect(size.scroll).toBeLessThanOrEqual(size.width + 1);
  await page.getByRole("button", { name: "Web", exact: true }).click();
  await page.getByRole("button", { name: "Open boarding pass", exact: true }).click();
  await expect(page.locator(".chat-action-note")).toContainText("completed in the backend demo handler");
});

test("a refused preview request names the service instead of echoing Failed to fetch", async ({ page }) => {
  // Nothing answers: no preview and no health probe. The reader has to learn which service to start.
  await page.route("**/health", (route) => route.abort("failed"));
  await page.route("**/api/preview/compose/render", async (route) => {
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 400, headers: { "Content-Type": "text/plain" }, body: "Disallowed CORS origin" });
      return;
    }
    await route.abort("failed");
  });
  await prepareFormalWidget(page);
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  // The page can keep more than one preview tree mounted; the first is the one it shows.
  const alert = page.getByTestId("native-preview-failure").first();
  await expect(alert).toContainText("Compose preview service unreachable");
  await expect(alert).toContainText("./scripts/dev.sh");
  await expect(alert).toContainText("service overview");
  await expect(alert).not.toContainText("8200");
  await expect(alert).not.toContainText("Failed to fetch");
  await expect(alert).toContainText("/api/preview/compose/render");
});

test("a preview blocked by the origin allow-list names the page address", async ({ page }) => {
  // The service answers the health probe but refuses this origin, which is what a dev server on
  // an unlisted port looks like. "Start the service" would send the reader the wrong way.
  await page.route("**/health", (route) => route.fulfill({ status: 200, body: "ok" }));
  await page.route("**/api/preview/compose/render", (route) => route.abort("failed"));
  await prepareFormalWidget(page);
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  // Every screen failed for the same reason, so the matrix explains it once instead of three times.
  const alert = page.getByTestId("native-preview-failure").first();
  await expect(alert).toContainText("This page's address is not allowed");
  await expect(alert).toContainText("./scripts/dev.sh");
  await expect(alert).toContainText("service overview");
  await expect(alert).toContainText("LITTLEPRESS_PLAYGROUND_ORIGINS");
  await expect(alert).not.toContainText("5175");
  await expect(alert).not.toContainText("5174");
  await expect(alert).not.toContainText("Start the local service");
  for (const id of ["pixel-10-pro", "pixel-11-pro-fold-folded", "pixel-11-pro-fold-unfolded"]) {
    const card = page.getByTestId(`compose-preview-${id}`);
    await expect(card).toContainText("This page's address is not allowed");
    await expect(card).not.toContainText("LITTLEPRESS_PLAYGROUND_ORIGINS");
  }
});

test("a Compose preview that failed to build says it did not start and points to the launch terminal", async ({ page }) => {
  await page.route("**/api/preview/compose/render", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
    await route.fulfill({
      status: 503,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        detail: "Compose preview service did not start; check the launch terminal for the reason.",
        error_type: "preview_not_started",
      }),
    });
  });
  await prepareFormalWidget(page);
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  const alert = page.getByTestId("native-preview-failure").first();
  await expect(alert).toContainText("Compose preview did not start");
  await expect(alert).toContainText("terminal");
  await expect(alert).toContainText("./scripts/dev.sh");
  await expect(alert).not.toContainText("could not render this surface");
});

test("a Compose preview that is starting asks the reader to retry instead of reporting a build failure", async ({ page }) => {
  await page.route("**/api/preview/compose/render", async (route) => {
    if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
    await route.fulfill({
      status: 503,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        detail: "Compose preview service is starting; retry shortly.",
        error_type: "preview_starting",
      }),
    });
  });
  await prepareFormalWidget(page);
  await page.getByRole("button", { name: "Compose", exact: true }).click();
  const alert = page.getByTestId("native-preview-failure").first();
  await expect(alert).toContainText("Compose preview is starting");
  await expect(alert).toContainText("Retry shortly");
  await expect(alert).not.toContainText("failed to build");
});

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 1000 }]) {
  test(`SwiftUI can retry, download and return to Web at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route("**/api/preview/capabilities", (route) => route.fulfill({ json: { swiftui: true } }));
    let attempts = 0;
    const swiftuiPngHeaders = {
      ...corsHeaders,
      "Content-Type": "image/png",
      "Access-Control-Expose-Headers": "X-LittlePress-Preview-Width,X-LittlePress-Preview-Height,X-LittlePress-Preview-Diagnostics,X-LittlePress-Preview-Density",
      "X-LittlePress-Preview-Width": "1206",
      "X-LittlePress-Preview-Height": "2622",
      "X-LittlePress-Preview-Density": "3",
      "X-LittlePress-Preview-Diagnostics": '["Catalyst iPad idiom"]',
    };
    await page.route("**/api/preview/swiftui/render", async (route) => {
      if (route.request().method() === "OPTIONS") return route.fulfill({ status: 204, headers: corsHeaders });
      const body = route.request().postDataJSON();
      if (body.surface?.artifact_id !== "artifact_widget_restored") {
        // Ignore background preset prefetches so they neither fail assertions nor skew retry counts.
        return route.fulfill({ status: 200, headers: swiftuiPngHeaders, body: transportPng });
      }
      expect(body.device_profile).toBe("iphone-17-pro");
      attempts += 1;
      if (attempts === 1) return route.fulfill({ status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" }, body: JSON.stringify({ detail: "Start the Mac Catalyst preview worker on this Mac." }) });
      await route.fulfill({
        status: 200,
        headers: swiftuiPngHeaders,
        body: transportPng,
      });
    });
    await prepareFormalWidget(page);
    await page.getByRole("button", { name: "SwiftUI", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("Start the Mac Catalyst");
    await page.getByRole("button", { name: "Refresh SwiftUI preview" }).click();
    await expect(page.getByRole("img", { name: "Read-only SwiftUI rendering of the generated widget" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Download SwiftUI preview" })).toHaveAttribute("download", "littlepress-swiftui.png");
    expect(attempts).toBe(2);
    const size = await page.evaluate(() => ({ width: document.documentElement.clientWidth, scroll: document.body.scrollWidth }));
    expect(size.scroll).toBeLessThanOrEqual(size.width + 1);
    await page.getByRole("button", { name: "Web", exact: true }).click();
    await expect(page.getByRole("button", { name: "Open boarding pass", exact: true })).toBeVisible();
  });
}

// Sign-in is off in this file, so every paid feature is on: these readers have SwiftUI, but a
// deployment without a Mac preview host cannot draw it. Readers without the feature are in
// paid-features.spec.ts.
test("where this studio draws no SwiftUI previews, the SwiftUI tab says what it needs", async ({ page }) => {
  await page.route("**/api/preview/capabilities", (route) => route.fulfill({ json: { swiftui: false } }));
  const rendered: string[] = [];
  await page.route("**/api/preview/swiftui/render", (route) => { rendered.push(route.request().method()); return route.abort(); });
  await prepareFormalWidget(page);
  await expect(page.getByRole("button", { name: "Compose", exact: true })).toBeVisible();
  // "Show all" would put a SwiftUI preview beside the others, so it stays where SwiftUI is drawn.
  await expect(page.getByRole("button", { name: "Show all", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "SwiftUI", exact: true }).click();
  const notice = page.getByRole("status").filter({ hasText: "SwiftUI previews are drawn only when Playground runs on a Mac with local native previews turned on." });
  await expect(notice).toBeVisible();
  await expect(notice.getByRole("link")).toHaveCount(0);
  expect(rendered).toEqual([]);
  await page.getByRole("button", { name: "Web", exact: true }).click();
  await expect(page.getByRole("button", { name: "Open boarding pass", exact: true })).toBeVisible();
});

test("with SwiftUI chosen where it is not offered, browsing presets never asks the SwiftUI service", async ({ page }) => {
  await page.route("**/api/preview/capabilities", (route) => route.fulfill({ json: { swiftui: false } }));
  const rendered: string[] = [];
  await page.route("**/api/preview/swiftui/render", (route) => { rendered.push(route.request().url()); return route.abort(); });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "SwiftUI", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "SwiftUI previews are drawn only when Playground runs on a Mac with local native previews turned on." })).toBeVisible();
  // The neighbouring presets are prefetched 200 ms after a preset opens; SwiftUI must not be among them.
  await page.getByRole("button", { name: "Restaurant booking", exact: true }).click();
  await page.waitForTimeout(600);
  expect(rendered).toEqual([]);
});
