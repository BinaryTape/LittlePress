import { expect, test, type Page } from "@playwright/test";

// The Atlas pages are Playground React (src/atlas) reading the Atlas service through the
// /atlas-lab/ proxy, which follows LITTLEPRESS_ATLAS_TEST_URL.
test.skip(!process.env.LITTLEPRESS_ATLAS_TEST_URL, "Requires the local Atlas service");

// The test service runs with login off, so All is every component, as a platform admin sees it
// online; an ordinary reader's All is the 32 components generation uses (the Chat Widget list).
const ALL = 69;
const CHAT_WIDGET = 32;
const USED = 40;
const BOTH = 24;

const english = (page: Page) => page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" })));
const chinese = (page: Page) => page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "zh" })));
const cards = (page: Page) => page.locator(".widget-primitive-card");
const heading = (page: Page) => page.locator("#view h1");

const menuButton = (page: Page) => page.locator(".workspace-menu-button");

/**
 * On a narrow window the rail (filters, then the components) is the menu of the single-line
 * header. The preview settings are a row above the page, outside the menu, so they are used with
 * the menu closed (the page behind an open menu takes no clicks).
 */
async function openRail(page: Page, width: number) {
  if (width > 900) return;
  if (await menuButton(page).getAttribute("aria-expanded") !== "true") await menuButton(page).click();
}
async function closeRail(page: Page, width: number) {
  if (width > 900) return;
  if (await menuButton(page).getAttribute("aria-expanded") === "true") await page.keyboard.press("Escape");
}
/** On narrow windows the controls are behind the preview-settings summary. */
async function expandPreviewSettings(page: Page) {
  const disclosure = page.getByRole("button", { name: /^(Preview settings|预览设置)$/, exact: true });
  if (await disclosure.isVisible() && await disclosure.getAttribute("aria-expanded") === "false") await disclosure.click();
}
/** The style switch shows the current style; open it and choose another. */
async function chooseStyle(page: Page, name: string) {
  await expandPreviewSettings(page);
  await page.getByRole("button", { name: /^(Style|风格) / }).click();
  await page.getByRole("dialog", { name: /^(Style|风格)$/ }).getByRole("button", { name, exact: true }).click();
}

for (const language of ["en", "zh"] as const) {
  test(`Atlas narrow preview settings keep the page and selections when folded (${language})`, async ({ page }) => {
    await (language === "en" ? english(page) : chinese(page));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/atlas/");
    await expect(cards(page)).toHaveCount(ALL);
    const settings = page.getByRole("button", { name: language === "en" ? "Preview settings" : "预览设置", exact: true });
    const styleSwitch = page.getByRole("button", { name: /^(Style|风格) / });
    const preview = cards(page).first().locator(".lp-preview-host [data-preview-theme]");
    await expect(settings).toHaveAttribute("aria-expanded", "false");
    await expect(settings).toContainText(language === "en" ? "Neutral · EN · Phone · Light" : "Neutral · EN · 手机 · 浅色");
    await expect(styleSwitch).toBeHidden();
    expect((await cards(page).first().boundingBox())!.y).toBeLessThan(300);
    await expect(cards(page).first().locator(".widget-primitive-preview")).toHaveCSS("height", "180px");

    await settings.click();
    await chooseStyle(page, "Editorial");
    await page.getByRole("group", { name: language === "en" ? "Preview language" : "预览语言", exact: true }).getByRole("button", { name: "中文", exact: true }).click();
    await page.getByRole("group", { name: language === "en" ? "Device" : "设备", exact: true }).getByRole("button", { name: language === "en" ? "Tablet" : "平板", exact: true }).click();
    await page.getByRole("button", { name: language === "en" ? "Toggle preview light and dark mode" : "切换预览明暗", exact: true }).click();
    const url = page.url();
    await settings.click();
    await expect(settings).toHaveAttribute("aria-expanded", "false");
    await expect(settings).toContainText(language === "en" ? "Editorial · 中文 · Tablet · Dark" : "Editorial · 中文 · 平板 · 深色");
    await expect(page).toHaveURL(url);
    await expect(preview).toHaveAttribute("data-pack", "editorial");
    await expect(preview).toHaveAttribute("data-mode", "dark");
    await expect(cards(page).first().locator(".lp-preview-host [data-lang]")).toHaveAttribute("data-lang", "zh");

    await page.locator('.widget-primitive-link[href="#/c/M1"]').click();
    await expect(heading(page)).toContainText("LPText");
    await expect(settings).toHaveAttribute("aria-expanded", "false");
    await expandPreviewSettings(page);
    await expect(page.getByRole("group", { name: language === "en" ? "Device" : "设备", exact: true }).getByRole("button", { name: language === "en" ? "Tablet" : "平板", exact: true })).toHaveAttribute("aria-pressed", "true");
    const tokens = page.getByRole("button", { name: language === "en" ? "Design tokens" : "设计 tokens", exact: true });
    await tokens.click();
    const sheet = page.getByRole("dialog", { name: language === "en" ? "Design tokens" : "设计 tokens", exact: true });
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(tokens).toBeFocused();
    await expect(settings).toHaveAttribute("aria-expanded", "true");

    // A wide toolbar still displays every control when the narrow summary is folded. Opening
    // tokens there keeps the focus destination visible if the window becomes narrow again.
    await settings.click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(settings).toBeHidden();
    await expect(styleSwitch).toBeVisible();
    await tokens.click();
    await expect(sheet).toBeVisible();
    await page.setViewportSize({ width: 900, height: 900 });
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(tokens).toBeFocused();
    await expect(settings).toHaveAttribute("aria-expanded", "true");

    // A direct tokens link starts above the catalogue and keeps its focus destination open.
    await page.goto("/atlas/#/design-tokens");
    await page.reload();
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(tokens).toBeFocused();
    await expect(settings).toHaveAttribute("aria-expanded", "true");
  });
}

for (const width of [1440, 1024, 390]) {
  test(`Atlas component navigation at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await english(page);
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/atlas/");
    await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
    await expect(cards(page)).toHaveCount(ALL);
    // Each card draws its first demo in a shadow root, with Atlas's own styles.
    const firstPreview = cards(page).first().locator(".lp-preview-host [data-preview-theme]");
    await expect(firstPreview).not.toBeEmpty();
    expect(await firstPreview.evaluate((element) => element.getRootNode() instanceof ShadowRoot)).toBe(true);
    // The Lab lists components only: no content-type tabs, no Fixed destinations.
    await expect(page.locator(".content-type-tabs")).toHaveCount(0);
    await openRail(page, width);
    const filters = page.getByRole("group", { name: "Available in" });
    // One checkbox per destination in navigation.json; nothing checked is All.
    await expect(filters.getByRole("checkbox")).toHaveCount(3);
    await filters.getByRole("checkbox", { name: "Chat Widget" }).click();
    await expect(page).toHaveURL(/\/atlas\/#\/browse\/chat-widget\/components$/);
    await closeRail(page, width);
    await expect(cards(page)).toHaveCount(CHAT_WIDGET);
    await page.locator('.widget-primitive-link[href="#/c/M22"]').click();
    await expect(heading(page)).toContainText("LPInputField");
    await expect(page.locator(".d-head .usage")).toHaveAttribute("aria-label", "Available in");
    await expect(page.locator(".d-head .usage")).toContainText("Report: not available");
    await openRail(page, width);
    await expect(filters.getByRole("checkbox", { name: "Chat Widget" })).toBeChecked();
    await closeRail(page, width);
    await page.locator(".backrow a").click();
    await expect(page).toHaveURL(/\/atlas\/#\/browse\/chat-widget\/components$/);
    await expect(cards(page)).toHaveCount(CHAT_WIDGET);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Chat Widget", exact: true })).toBeVisible();
    // Design tokens open in a sheet over the list, which stays as it was underneath.
    await expandPreviewSettings(page);
    await page.getByRole("button", { name: "Design tokens", exact: true }).click();
    const sheet = page.getByRole("dialog", { name: "Design tokens", exact: true });
    await expect(sheet.getByRole("heading", { name: "Design tokens", exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/atlas\/#\/browse\/chat-widget\/components$/);
    await expect(cards(page)).toHaveCount(CHAT_WIDGET);
    // Role descriptions come from message keys held in arrays; a missing key renders as the raw key.
    await expect(sheet.locator(".swatch small").first()).toHaveText("Page canvas");
    await expect(sheet).not.toContainText(/\b(?:color|type|radius)[A-Z]\w+\b/);
    await page.screenshot({ path: `../../build/flow-fixed/atlas-tokens-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole("heading", { name: "Chat Widget", exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });
}

for (const width of [1440, 390]) {
  test(`Atlas style switch folds after a choice and design tokens open over the page at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await english(page);
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/atlas/");
    await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
    await expandPreviewSettings(page);
    const styleSwitch = page.getByRole("button", { name: /^Style / });
    const styles = page.getByRole("dialog", { name: "Style", exact: true });
    const sheet = page.getByRole("dialog", { name: "Design tokens", exact: true });
    const scrollY = () => page.evaluate(() => window.scrollY);
    // Folded at first: only the current style shows. Opened, a choice applies and folds it again.
    await expect(styleSwitch).toHaveAccessibleName("Style Neutral");
    await expect(styleSwitch).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("button", { name: "Editorial", exact: true })).toHaveCount(0);
    await styleSwitch.click();
    await expect(styleSwitch).toHaveAttribute("aria-expanded", "true");
    await expect(styles.getByRole("button")).toHaveText(["Neutral", "Editorial", "Minimal", "System", "Tonal"]);
    await styles.getByRole("button", { name: "Editorial", exact: true }).click();
    await expect(styles).toBeHidden();
    await expect(styleSwitch).toHaveAttribute("aria-expanded", "false");
    await expect(styleSwitch).toHaveAccessibleName("Style Editorial");
    await expect(cards(page).first().locator(".lp-preview-host [data-preview-theme]")).toHaveAttribute("data-pack", "editorial");
    // A filter, a search and a reading position that the sheet must leave alone.
    await openRail(page, width);
    await page.getByRole("group", { name: "Available in" }).getByRole("checkbox", { name: "Report" }).click();
    await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
    await openRail(page, width);
    // A broad search still narrows Report, but leaves enough cards for a reading position in
    // a wide 1000 px window; the six "chart" matches fit without scrolling after density changes.
    await page.getByRole("searchbox", { name: "Search items" }).fill("a");
    await expect.poll(() => cards(page).count()).toBeLessThan(24);
    const shown = await cards(page).count();
    await closeRail(page, width);
    // On a wide window the row of preview settings stays at the top, so the sheet opens from
    // further down the list; on a narrow one the row scrolls away with the page.
    if (width > 900) await page.evaluate(() => window.scrollTo(0, 300));
    const listUrl = page.url();
    const listScroll = await scrollY();
    if (width > 900) expect(listScroll).toBeGreaterThan(0);
    await expandPreviewSettings(page);
    await page.getByRole("button", { name: "Design tokens", exact: true }).click();
    await expect(sheet).toBeVisible();
    if (width <= 900) await expect(menuButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page).toHaveURL(listUrl);
    // The sheet scrolls inside; the page behind keeps its place, from the moment the sheet is open.
    // On a wide window opening it does not move the page either.
    await sheet.evaluate((element) => Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)));
    const behind = await scrollY();
    if (width > 900) expect(behind).toBe(listScroll);
    await page.mouse.move(width / 2, 600);
    await page.mouse.wheel(0, 800);
    await expect.poll(() => sheet.locator(".tokens-sheet-content").evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await scrollY()).toBe(behind);
    // With the content unchanged, opening, scrolling and closing the sheet leave the exact
    // nonzero reading position intact on a wide window.
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(sheet).toBeHidden();
    expect(await scrollY()).toBe(behind);

    // Choosing a style changes the previews behind the sheet. The browser can adjust its
    // scroll anchor while those samples change; closing must preserve the position after that.
    await page.getByRole("button", { name: "Design tokens", exact: true }).click();
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: /^Minimal/ }).click();
    await expect(sheet).toBeVisible();
    await expect(cards(page).first().locator(".lp-preview-host [data-preview-theme]")).toHaveAttribute("data-pack", "minimal");
    const styledScroll = await scrollY();
    await sheet.getByRole("button", { name: "Close", exact: true }).click();
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(listUrl);
    expect(await scrollY()).toBe(styledScroll);
    await expect(cards(page)).toHaveCount(shown);
    await expect(cards(page).first().locator(".lp-preview-host [data-preview-theme]")).toHaveAttribute("data-pack", "minimal");
    await openRail(page, width);
    await expect(page.getByRole("searchbox", { name: "Search items" })).toHaveValue("a");
    await expect(page.getByRole("group", { name: "Available in" }).getByRole("checkbox", { name: "Report" })).toBeChecked();
    await closeRail(page, width);
    await expect(styleSwitch).toHaveAccessibleName("Style Minimal");
    await expect(styleSwitch).toHaveAttribute("aria-expanded", "false");
    // The choice is kept in this browser, and the switch is folded again after a reload.
    await page.reload();
    await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
    await expandPreviewSettings(page);
    await expect(styleSwitch).toHaveAccessibleName("Style Minimal");
    await expect(styleSwitch).toHaveAttribute("aria-expanded", "false");
    // Over a component page: Escape and a click outside close the sheet and change nothing else.
    await page.locator('.widget-primitive-link[href="#/c/S42"]').click();
    await expect(heading(page)).toContainText("BarChart");
    const componentUrl = page.url();
    if (width > 900) await page.evaluate(() => window.scrollTo(0, 500));
    const componentScroll = await scrollY();
    const openSheet = async () => {
      await expandPreviewSettings(page);
      await page.getByRole("button", { name: "Design tokens", exact: true }).click();
      await expect(sheet).toBeVisible();
    };
    await openSheet();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(componentUrl);
    expect(await scrollY()).toBe(componentScroll);
    await expect(page.locator(".demo-block .screen").first()).toHaveAttribute("data-pack", "minimal");
    // Focus goes back to the button that opened it.
    await expect(page.getByRole("button", { name: "Design tokens", exact: true })).toBeFocused();
    await openSheet();
    // The sheet keeps at least 12 px free on each side; its size is not read while it zooms in.
    await page.mouse.click(4, 500);
    await expect(sheet).toBeHidden();
    await expect(page).toHaveURL(componentUrl);
    if (width > 900) {
      // The dimmed rail and Settings only close the sheet: no trip to another page, no Settings dialog.
      await openSheet();
      await page.mouse.click(30, 30);
      await expect(sheet).toBeHidden();
      await expect(page).toHaveURL(componentUrl);
      await openSheet();
      const settings = (await page.locator(".workspace-settings-trigger").boundingBox())!;
      await page.mouse.click(settings.x + settings.width / 2, settings.y + settings.height / 2);
      await expect(sheet).toBeHidden();
      await expect(page.getByRole("dialog", { name: "Settings" })).toHaveCount(0);
      await expect(page).toHaveURL(componentUrl);
    }
    expect(errors).toEqual([]);
  });
}

test("Atlas has one rail, and the preview settings stay above the page while it scrolls", async ({ page }) => {
  await english(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/atlas/");
  await expect(cards(page)).toHaveCount(ALL);
  // The filters and the components share one rail, filters first, and the page starts right
  // after it: no second column.
  const rail = page.getByRole("complementary", { name: "Workspace navigation" });
  const filters = rail.getByRole("group", { name: "Available in" });
  const items = rail.getByRole("navigation", { name: "Item navigation" });
  await expect(filters).toBeVisible();
  await expect(items.getByRole("link", { name: /LPButton/ })).toBeVisible();
  expect((await filters.boundingBox())!.y).toBeLessThan((await items.boundingBox())!.y);
  // The list scrolls under the heading and grouping; the search sits at the foot of the rail.
  const list = (await page.locator("#atlas-context-nav").boundingBox())!;
  expect((await rail.getByRole("searchbox", { name: "Search items" }).boundingBox())!.y).toBeGreaterThanOrEqual(list.y + list.height);
  const railBox = (await rail.boundingBox())!;
  expect((await page.locator("#view").boundingBox())!.x).toBe(railBox.x + railBox.width);
  // The preview settings are a row above the page that stays at the top while the page scrolls,
  // and still works there.
  const bar = page.getByRole("group", { name: "Preview settings" });
  await expect(bar.getByRole("button", { name: /^Style / })).toBeVisible();
  // A first visit previews in English, and English comes first.
  const languages = bar.getByRole("group", { name: "Preview language" }).getByRole("button");
  await expect(languages).toHaveText(["EN", "中文"]);
  await expect(languages.first()).toHaveAttribute("aria-pressed", "true");
  await expect(cards(page).first().locator(".lp-preview-host [data-lang]")).toHaveAttribute("data-lang", "en");
  await page.evaluate(() => window.scrollTo(0, 1500));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(1500);
  expect((await bar.boundingBox())!.y).toBe(0);
  const previewLanguage = cards(page).first().locator(".lp-preview-host [data-lang]");
  await bar.getByRole("button", { name: "EN", exact: true }).click();
  await expect(previewLanguage).toHaveAttribute("data-lang", "en");
  await bar.getByRole("button", { name: "中文", exact: true }).click();
  await expect(previewLanguage).toHaveAttribute("data-lang", "zh");
  expect((await bar.boundingBox())!.y).toBe(0);
});

// The links do not depend on the width; once is enough.
test("Atlas design tokens links open the sheet over the page and close back to it", async ({ page }) => {
  await english(page);
  const sheet = page.getByRole("dialog", { name: "Design tokens", exact: true });
  await page.goto("/atlas/#/browse/report/components");
  await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
  await page.goto("/atlas/#/design-tokens");
  await expect(sheet).toBeVisible();
  await expect(heading(page)).toHaveText("Report");
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/#\/browse\/report\/components$/);
  await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
  await page.locator('.widget-primitive-link[href="#/c/S42"]').click();
  await expect(heading(page)).toContainText("BarChart");
  await page.goto("/atlas/#/tokens");
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: /^Minimal/ }).click();
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/#\/c\/S42$/);
  await expect(page.locator(".demo-block .screen").first()).toHaveAttribute("data-pack", "minimal");
  await page.locator(".backrow a").click();
  await expect(page).toHaveURL(/#\/browse\/report\/components$/);
  // Opened directly or refreshed, the list of all components is underneath.
  await page.goto("about:blank");
  await page.goto("/atlas/#/design-tokens");
  await expect(sheet).toBeVisible();
  await expect(heading(page)).toHaveText("All");
  await page.reload();
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page).toHaveURL(/#\/browse\/all\/components$/);
  await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
  // Back opens the sheet again; Forward closes it.
  await page.goBack();
  await expect(sheet).toBeVisible();
  await page.goForward();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
});

for (const width of [1440, 390]) {
  test(`Atlas filters intersect and the list regroups at ${width}px`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await chinese(page);
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/atlas/#/browse/all/components");
    await page.evaluate(() => localStorage.removeItem("lp-group"));
    await page.reload();
    await openRail(page, width);
    const filters = page.getByRole("group", { name: "能在哪里用" });
    await filters.getByRole("checkbox", { name: "对话组件" }).click();
    await openRail(page, width);
    await filters.getByRole("checkbox", { name: "报告" }).click();
    await expect(page).toHaveURL(/#\/browse\/chat-widget\+report\/components$/);
    await closeRail(page, width);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("对话组件和报告都能用");
    // Report is the components its compiler emits, all of which a Widget can emit too.
    await expect(cards(page)).toHaveCount(BOTH);
    await expect(page.locator(".browser-content-head span")).toHaveText(String(BOTH));
    // By type is the default; empty groups are hidden (a report has no controls).
    await expect(page.locator(".browser-component-group h2")).toHaveText(["布局", "文字", "内容"]);
    await openRail(page, width);
    const groupBy = page.getByRole("group", { name: "分组方式" });
    await expect(groupBy.getByRole("button", { name: "按类型" })).toHaveAttribute("aria-pressed", "true");
    await groupBy.getByRole("button", { name: "按场景" }).click();
    await expect(page.locator(".browser-component-group h2")).toHaveText(["基础组件", "数据图表", "故事与活动"]);
    await expect(page.locator("#atlas-context-nav h4")).toHaveText(["基础组件", "数据图表", "故事与活动"]);
    await expect(groupBy.getByRole("button", { name: "按场景" })).toBeFocused();
    await page.screenshot({ path: `../../build/atlas-usage-filter/filters-scenario-${width}.png`, fullPage: true });
    // The grouping is a per-viewer setting; the filters live in the URL.
    await page.reload();
    await expect(page.locator(".browser-component-group h2").first()).toHaveText("基础组件");
    await page.locator('.widget-primitive-link[href="#/c/S19"]').click();
    await expect(page.locator(".backrow .crumb")).toHaveText("对话组件和报告都能用");
    await page.locator(".backrow a").click();
    await expect(page).toHaveURL(/#\/browse\/chat-widget\+report\/components$/);
    await openRail(page, width);
    await filters.getByRole("checkbox", { name: "对话组件" }).click();
    await expect(page).toHaveURL(/#\/browse\/report\/components$/);
    await openRail(page, width);
    await filters.getByRole("checkbox", { name: "报告" }).click();
    await expect(page).toHaveURL(/#\/browse\/all\/components$/);
    await closeRail(page, width);
    await expect(cards(page)).toHaveCount(ALL);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.evaluate(() => localStorage.removeItem("lp-group"));
    expect(errors).toEqual([]);
  });
}

test("the item search narrows the navigation and the cards together", async ({ page }) => {
  await english(page);
  await page.goto("/atlas/");
  await expect(cards(page)).toHaveCount(ALL);
  const search = page.getByRole("searchbox", { name: "Search items" });
  await search.fill("lpgrid");
  await expect(page.locator("#atlas-context-nav a")).toHaveText(["M10 LPGrid"]);
  await expect(cards(page)).toHaveCount(1);
  // The count is what the filters leave, not what the search shows.
  await expect(page.locator(".browser-content-head span")).toHaveText(String(ALL));
  await search.fill("no such component");
  await expect(page.locator("#atlas-context-nav")).toContainText("No matching items");
  await expect(cards(page)).toHaveCount(0);
  await search.fill("");
  await expect(cards(page)).toHaveCount(ALL);
});

test("deprecated components and ones generation never uses carry a note on their card, in the rail and on their page", async ({ page }) => {
  // The service sends every component to every reader, marking both kinds. Deprecated is the note
  // a component carries when it is both.
  await english(page);
  await page.goto("/atlas/");
  await expect(cards(page)).toHaveCount(ALL);
  const unused = "Not used by generation";
  const deprecated = "Deprecated";
  const card = (id: string) => cards(page).filter({ has: page.locator(`.widget-primitive-link[href="#/c/${id}"]`) });
  await expect(cards(page).locator(".unused-note")).toHaveCount(ALL - USED);
  await expect(card("S33").locator(".unused-note")).toHaveText(deprecated);
  await expect(card("M11").locator(".unused-note")).toHaveText(unused);
  await expect(card("M1").locator(".unused-note")).toHaveCount(0);
  const rail = page.locator("#atlas-context-nav");
  await expect(rail.locator(".unused-note")).toHaveCount(ALL - USED);
  await expect(rail.locator('a[href="#/c/S33"] .unused-note')).toHaveText(deprecated);
  await expect(rail.locator('a[href="#/c/M11"] .unused-note')).toHaveText(unused);
  await expect(rail.locator('a[href="#/c/M1"] .unused-note')).toHaveCount(0);
  // The Chat Widget list is what generation uses: no notes there.
  await page.goto("/atlas/#/browse/chat-widget/components");
  await expect(cards(page)).toHaveCount(CHAT_WIDGET);
  await expect(page.locator(".unused-note")).toHaveCount(0);
  await page.goto("/atlas/#/c/S33");
  await expect(heading(page)).toContainText("ShareCta");
  await expect(page.locator(".d-head .unused-note")).toHaveText(deprecated);
  await page.goto("/atlas/#/c/M1");
  await expect(heading(page)).toContainText("LPText");
  await expect(page.locator(".d-head .unused-note")).toHaveCount(0);
});

test("the component note follows the interface language", async ({ page }) => {
  await chinese(page);
  await page.goto("/atlas/#/c/M11");
  await expect(heading(page)).toContainText("LPPager");
  await expect(page.locator(".d-head .unused-note")).toHaveText("生成时不使用");
  await page.goto("/atlas/#/c/S33");
  await expect(heading(page)).toContainText("ShareCta");
  await expect(page.locator(".d-head .unused-note")).toHaveText("已过时");
});

test("removed and malformed Atlas links land on a component list", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await english(page);
  for (const [hash, title] of [
    ["#/browse/%/components", "All"], ["#/browse/all/%E0%A4%A", "All"], ["#/browse/retired/layouts", "All"],
    ["#/long-form/report", "All"], ["#/sample/finance", "All"], ["#/browse/report/samples", "Report"], ["#/widget/primitives", "Chat Widget"],
  ]) {
    await page.goto(`/atlas/${hash}`);
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    await expect(cards(page).first()).toBeVisible();
  }
  // A component id the catalog does not have says so and offers a way back, as the old Lab did.
  await page.goto("/atlas/#/c/S999");
  await expect(page.getByRole("heading", { name: "404 · Page not found" })).toBeVisible();
  await expect(page.locator("#view")).toContainText("This component was not found.");
  const back = page.getByRole("link", { name: "Back to Widget" });
  await expect(back).toHaveAttribute("href", "#/browse/chat-widget/components");
  await back.click();
  await expect(page).toHaveURL(/\/atlas\/#\/browse\/chat-widget\/components$/);
  await expect(page.getByRole("heading", { name: "Chat Widget", exact: true })).toBeVisible();
  await expect(cards(page).first()).toBeVisible();
  expect(errors).toEqual([]);
});

test("legacy Atlas URLs keep component details and preview themes only change the preview", async ({ page }) => {
  await english(page);
  await page.goto("/atlas/#/long-form/report");
  await expect(page.getByRole("group", { name: "Available in" }).getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(cards(page)).toHaveCount(ALL);
  await page.goto("/atlas/#/c/M22");
  await expect(heading(page)).toContainText("LPInputField");
  const shell = page.locator("body");
  const before = await shell.evaluate((element) => getComputedStyle(element).backgroundColor);
  await chooseStyle(page, "Tonal");
  await page.getByRole("button", { name: "Toggle preview light and dark mode" }).click();
  const screen = page.locator(".demo-block .screen").first();
  await expect(screen).toHaveAttribute("data-mode", "dark");
  await expect(screen).toHaveAttribute("data-pack", "m3");
  expect(await shell.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(before);
  // The device frame scales to the space it has and keeps the phone's proportions.
  const scaled = await page.locator(".atlas-device-preview").first().evaluate((element) => element.getBoundingClientRect());
  expect(Math.round(scaled.width / scaled.height * 100)).toBe(Math.round(450 / 920 * 100));
  // The frame and status bar artwork load for each device (a renamed asset would 404).
  const artworkLoaded = (device: string) => page.locator(`.demo-block .device.${device}`).first().locator("img.device-art, img.system-bar")
    .evaluateAll((images) => images.length === 2 && images.every((image) => (image as HTMLImageElement).naturalWidth > 0));
  await expect.poll(() => artworkLoaded("phone")).toBe(true);
  await page.screenshot({ path: "../../build/flow-fixed/component-dark-preview.png" });
  await page.getByRole("button", { name: "Tablet" }).click();
  await expect(page.locator(".demo-block .device.tablet").first()).toBeVisible();
  await expect.poll(() => artworkLoaded("tablet")).toBe(true);
  await expect(page.locator(".demo-block .pv-modal").first()).toBeVisible();
});

test("a component page lists the demos, the reference sections and its neighbours", async ({ page }) => {
  await english(page);
  await page.goto("/atlas/#/c/S19");
  await expect(heading(page)).toContainText("ComparisonTable");
  for (const title of ["Usage", "Props", "Data format", "Limits"]) {
    await expect(page.locator(".d-panel h3", { hasText: title })).toHaveCount(1);
  }
  await expect(page.locator(".d-panel h3", { hasText: "On an older app" })).toHaveCount(0);
  await expect(page.locator(".props-table tbody tr").first()).toBeVisible();
  // The usage example is a code block a reader can copy.
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.locator(".code-block [role=status]")).toHaveText(/Copied|Copy failed/);
  const previous = page.locator(".pn-row a").first();
  const next = page.locator(".pn-row a").last();
  await expect(previous).toContainText("Previous");
  await next.click();
  await expect(page).not.toHaveURL(/#\/c\/S19$/);
  await page.goBack();
  await expect(heading(page)).toContainText("ComparisonTable");
  // Docs a foundation component does not have yet are marked.
  await page.goto("/atlas/#/c/M7");
  await expect(page.locator(".d-props")).toBeVisible();
});

test("the Atlas page still lists components when the browser blocks site storage", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Blocked site data makes even reading localStorage throw.
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", {
    configurable: true, get() { throw new DOMException("The operation is insecure.", "SecurityError"); },
  }));
  await page.goto("/atlas/#/browse/all/components");
  await expect(cards(page)).toHaveCount(ALL);
  // Changing a preference writes to storage; the choice still applies for this visit.
  const groupBy = page.getByRole("group", { name: /Group by|分组方式/ });
  await groupBy.getByRole("button", { name: /By scenario|按场景/ }).click();
  await expect(page.locator(".browser-component-group h2").first()).toHaveText(/Foundation|基础组件/);
  expect(errors).toEqual([]);
});

for (const width of [1440, 390]) {
  test(`Atlas Neutral input previews share the existing control styles at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await chinese(page);
    await page.goto("/atlas/#/widget/primitives");
    await expect(cards(page).first()).toBeVisible();
    await chooseStyle(page, "Neutral");
    await page.getByRole("button", { name: "EN", exact: true }).click();
    const region = page.getByRole("region", { name: "控件", exact: true });
    // The control demos are spread over the cards' shadow roots.
    const styles = await region.evaluate((element) => {
      const roots = [...element.querySelectorAll(".lp-preview-host")].map((host) => host.shadowRoot!).filter(Boolean);
      const find = (selector: string) => roots.map((root) => root.querySelector(selector)).find(Boolean) as HTMLElement;
      const all = (selector: string) => roots.flatMap((root) => [...root.querySelectorAll<HTMLElement>(selector)]);
      const fieldStyle = getComputedStyle(find(".lp-field-shell"));
      const selectStyle = getComputedStyle(find("select").parentElement!);
      const choiceStyle = getComputedStyle(find('input[type="radio"]:checked'));
      return {
        existing: [fieldStyle.border, fieldStyle.borderRadius, fieldStyle.minHeight, fieldStyle.backgroundColor],
        select: [selectStyle.border, selectStyle.borderRadius, selectStyle.minHeight, selectStyle.backgroundColor],
        choiceAppearance: choiceStyle.appearance,
        choiceBackground: choiceStyle.backgroundColor,
        ink: getComputedStyle(find(".lp-field-label")).color,
        formButtons: all(".lp-form-demo .lp-btn").length,
        controls: all(".lp-control-demo").length,
        fits: all(".lp-control-demo").every((control) => control.scrollWidth <= control.clientWidth + 1),
      };
    });
    expect(styles.select).toEqual(styles.existing);
    expect(styles.choiceAppearance).toBe("none");
    expect(styles.choiceBackground).toBe(styles.ink);
    expect(styles.formButtons).toBe(1);
    expect(styles.controls).toBe(5);
    expect(styles.fits).toBe(true);
    await region.screenshot({ path: `../../build/widget-controls/atlas-neutral-inputs-${width}.png` });
  });
}

for (const [pack, name] of [["editorial", "Editorial"], ["minimal", "Minimal"], ["system", "System"], ["m3", "Tonal"]]) {
  test(`Atlas ${name} control previews use the selected pack without coloring the shell`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await chinese(page);
    await page.goto("/atlas/#/widget/primitives");
    const shellBackground = await page.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor);
    await chooseStyle(page, name);
    await page.getByRole("button", { name: "EN", exact: true }).click();
    const region = page.getByRole("region", { name: "控件", exact: true });
    const preview = region.locator("[data-preview-theme]").first();
    await expect(preview).toHaveAttribute("data-pack", pack);
    await region.screenshot({ path: `../../build/widget-controls/atlas-${pack}-inputs.png` });
    await page.getByRole("button", { name: "切换预览明暗", exact: true }).click();
    await expect(preview).toHaveAttribute("data-mode", "dark");
    expect(await page.locator("body").evaluate((element) => getComputedStyle(element).backgroundColor)).toBe(shellBackground);
    await region.screenshot({ path: `../../build/widget-controls/atlas-${pack}-inputs-dark.png` });
    await page.setViewportSize({ width: 390, height: 1000 });
    const fits = await region.evaluate((element) => [...element.querySelectorAll(".lp-preview-host")]
      .flatMap((host) => [...host.shadowRoot!.querySelectorAll<HTMLElement>(".lp-control-demo")])
      .every((control) => control.scrollWidth <= control.clientWidth + 1));
    expect(fits).toBe(true);
  });
}

test("the tool's theme does not reach the Atlas demos", async ({ page }) => {
  await english(page);
  await page.goto("/atlas/#/c/M6");
  const screen = page.locator(".demo-block .screen").first();
  await expect(screen).toBeVisible();
  const read = () => screen.evaluate((element) => {
    const button = element.querySelector(".lp-btn") ?? element;
    const style = getComputedStyle(button);
    return [style.fontFamily, style.fontSize, style.color, style.backgroundColor, getComputedStyle(element).getPropertyValue("--accent").trim()];
  });
  const before = await read();
  await page.addStyleTag({ content: ":root, body, #root { font-family: 'Courier New' !important; color: red !important; font-size: 23px !important; --accent: red; --background: red; --sys-sans: cursive; } * { font-family: 'Courier New' !important; }" });
  expect(await read()).toEqual(before);
});
