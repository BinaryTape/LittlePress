import { expect, test } from "@playwright/test";
import { reportPresetPath } from "./openPreset";

for (const width of [1440, 1024, 390]) {
  test(`workspace navigation and tools at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/playground");
    await expect(page.getByRole("textbox", { name: "Ask LittlePress" })).toBeVisible();
    if (width <= 900) await page.getByRole("button", { name: "Expand navigation" }).click();
    await page.getByRole("combobox", { name: "Choose page" }).click();
    await page.getByRole("option", { name: "Report", exact: true }).click();
    await expect(page).toHaveURL(/\/playground\/flow\/report$/);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("What should the report answer?");
    const logo = page.getByRole("link", { name: "LittlePress home" });
    await expect(logo).toBeVisible();
    const homeBounds = await logo.boundingBox();
    const navigation = page.getByRole("navigation", { name: "Workspace navigation" });
    const surfaces = ["Playground", "Atlas", "Docs"].map((name) => navigation.getByRole("link", { name, exact: true }));
    for (const link of surfaces) await expect(link).toBeVisible();
    // Calibration measured the archived Fixed line's printed pages; it left with that line.
    await expect(navigation.getByRole("link", { name: /Calibration/ })).toHaveCount(0);
    await expect(surfaces[0]).toHaveAttribute("aria-current", "page");
    const first = (await surfaces[0].boundingBox())!;
    const last = (await surfaces[2].boundingBox())!;
    if (width > 900) {
      // A wide window: a narrow rail down the left edge with the surfaces at its top, and the logo
      // at the top of the page's own rail beside it.
      expect(await navigation.boundingBox()).toEqual({ x: 0, y: 0, width: 60, height: 900 });
      expect(last.y).toBeGreaterThan(first.y);
      expect(homeBounds!.x).toBeGreaterThanOrEqual(60);
    } else {
      // A narrow one: logo, surfaces and menu button on one 56 px line across the top.
      const menu = await page.getByRole("button", { name: "Expand navigation" }).boundingBox();
      expect(await navigation.boundingBox()).toEqual({ x: 0, y: 0, width, height: 56 });
      for (const box of [homeBounds!, first, last, menu!]) expect(box.y + box.height).toBeLessThanOrEqual(56);
      expect(homeBounds!.x + homeBounds!.width).toBeLessThanOrEqual(first.x);
      expect(last.x + last.width).toBeLessThanOrEqual(menu!.x);
    }
    await page.screenshot({ path: `../../build/workspace-shell/report-${width}.png` });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await logo.focus();
    await expect(logo).toHaveAttribute("href", /\/en$/);
    await expect(page.getByRole("link", { name: /Playground/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /Calibration/ })).toHaveCount(0);
  });
}

for (const width of [320, 390, 768]) {
  test(`Atlas puts the logo, surfaces and menu on one line and keeps the page in place at ${width}px`, async ({ page }) => {
    test.skip(!process.env.LITTLEPRESS_ATLAS_TEST_URL, "Requires the local Atlas service");
    await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" })));
    const height = width === 320 ? 640 : 844;
    await page.setViewportSize({ width, height });
    await page.goto("/atlas/");
    await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
    const menu = page.locator(".workspace-menu-button");
    const settings = page.locator(".workspace-settings-trigger");
    // The page under the open menu takes no focus or clicks (an inert ancestor).
    const inert = () => page.locator("#view").evaluate((element) => Boolean(element.closest("[inert]")));
    const scrollY = () => page.evaluate(() => window.scrollY);
    expect(await page.getByRole("navigation", { name: "Workspace navigation" }).boundingBox()).toEqual({ x: 0, y: 0, width, height: 56 });
    const row = await Promise.all([page.getByRole("link", { name: "LittlePress home" }), page.getByRole("link", { name: "Playground" }), page.getByRole("link", { name: "Docs" }), menu].map((control) => control.boundingBox()));
    for (const box of row) {
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.y + box!.height).toBeLessThanOrEqual(56);
    }
    expect(row[0]!.x + row[0]!.width).toBeLessThanOrEqual(row[1]!.x);
    expect(row[2]!.x + row[2]!.width).toBeLessThanOrEqual(row[3]!.x);
    expect(row[3]!.x + row[3]!.width).toBeLessThanOrEqual(width);
    await expect(page.getByRole("link", { name: "Atlas" })).toHaveAttribute("aria-current", "page");
    await expect(settings).toBeHidden();
    // Scrolled, the cards pass under the header and nothing else stays on top of them.
    await page.evaluate(() => window.scrollTo(0, 844));
    const before = await scrollY();
    expect(before).toBe(844);
    const uncovered = await page.evaluate(() => [[16, 72], [innerWidth / 2, 72], [innerWidth - 16, 72], [innerWidth - 16, 120], [16, innerHeight - 16]]
      .map(([x, y]) => Boolean(document.elementFromPoint(x, y)?.closest("#view"))));
    expect(uncovered).toEqual([true, true, true, true, true]);
    await page.screenshot({ path: `../../build/workspace-shell/atlas-narrow-header-${width}.png` });
    // The collapsed preview settings stay above the page, outside the menu.
    const previewSettings = page.getByRole("group", { name: "Preview settings" });
    await expect(previewSettings.getByRole("button", { name: "Preview settings", exact: true })).toHaveAttribute("aria-expanded", "false");
    await expect(previewSettings.getByRole("button", { name: /^Style / })).toBeHidden();
    // The menu holds the filters, the components, the language and Settings, and scrolls on its
    // own: the page behind stays where it was.
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByRole("group", { name: "Available in" })).toBeVisible();
    await expect(page.getByRole("navigation", { name: "Item navigation" }).getByRole("link", { name: /LPButton/ })).toBeVisible();
    await expect(settings).toBeVisible();
    await expect.poll(inert).toBe(true);
    // Under the bar, down to the bottom of the window (once it has slid in).
    const menuPanel = page.getByRole("dialog", { name: "Workspace navigation" });
    await expect.poll(async () => Object.values((await menuPanel.boundingBox())!).map(Math.round)).toEqual([0, 56, width, height - 56]);
    // Tab from the menu button goes into the open menu.
    await menu.focus();
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest(".workspace-menu")))).toBe(true);
    // With every component in it the list is long; it scrolls inside the menu (the search stays
    // at the menu's foot), the page does not.
    const menuScroller = menuPanel.locator("#atlas-context-nav");
    await page.mouse.move(width / 2, height / 2);
    await page.mouse.wheel(0, 400);
    await expect.poll(() => menuScroller.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    expect(await scrollY()).toBe(before);
    await page.keyboard.press("Escape");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(menu).toBeFocused();
    await expect.poll(inert).toBe(false);
    expect(await scrollY()).toBe(before);
    await menu.click();
    await menu.click();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    // Settings opens from the menu, which closes first; focus then returns to the menu button.
    // A new interface language changes the text above, so the reading position is the card in
    // view, not the scroll offset.
    const inView = await page.locator(".widget-primitive-card").evaluateAll((cards) => cards.findIndex((element) => element.getBoundingClientRect().top >= 56));
    const card = page.locator(".widget-primitive-card").nth(inView);
    const cardTop = () => card.evaluate((element) => Math.round(element.getBoundingClientRect().top));
    const shownAt = await cardTop();
    await menu.click();
    await settings.click();
    const dialog = page.locator(".workspace-settings-close").locator("xpath=ancestor::*[@role='dialog']");
    await expect(dialog).toBeVisible();
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await dialog.locator("#workspace-interface-language").selectOption("zh");
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(menu).toBeFocused();
    await expect(page.getByRole("heading", { name: "全部", exact: true })).toBeAttached();
    // The browser keeps the node at the top of the screen in place (scroll anchoring). When that is
    // the card above, partly under the bar, this card moves by that card's own change in height
    // (26 px between English and Chinese here), not by the change of every card above it.
    expect(Math.abs(await cardTop() - shownAt)).toBeLessThanOrEqual(32);
    const settled = await scrollY();
    await page.mouse.wheel(0, 250);
    await expect.poll(scrollY).toBeGreaterThan(settled);
    // A wide window closes the menu and brings back the rails, with Settings at the foot of the
    // narrow one.
    await menu.click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    await expect(menu).toHaveCount(0);
    await expect(settings).toBeVisible();
    await expect.poll(inert).toBe(false);
    await page.setViewportSize({ width, height });
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    await expect(settings).toBeHidden();
    // A component in the menu opens its page and closes the menu.
    await menu.click();
    await page.locator('#atlas-context-nav a[href="#/c/M6"]').click();
    await expect(page.locator("#view h1")).toContainText("LPButton");
    await expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

test("the narrow menu keeps the page behind in place, even where the menu itself does not scroll", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
  await page.setViewportSize({ width: 390, height: 844 });
  // A report long enough to scroll, so the page behind the menu has a place to keep.
  await page.goto(reportPresetPath());
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 900));
  const scrollY = () => page.evaluate(() => window.scrollY);
  const before = await scrollY();
  const menu = page.locator(".workspace-menu-button");
  await menu.click();
  const settings = page.locator(".workspace-settings-trigger");
  await expect(settings).toBeVisible();
  // The rail fits in the menu here (its preset list scrolls inside), so a wheel over Settings
  // would reach the page without the shell's lock.
  const box = (await settings.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(200);
  expect(await scrollY()).toBe(before);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(await scrollY()).toBe(before);
});

test("a page opened from the narrow menu starts with the menu closed and takes taps", async ({ page }) => {
  test.skip(!process.env.LITTLEPRESS_ATLAS_TEST_URL, "Requires the local Atlas service");
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" })));
  await page.setViewportSize({ width: 390, height: 844 });
  const menu = page.locator(".workspace-menu-button");
  const leftOver = page.locator("[data-slot=sheet-content]");
  await page.goto("/playground");
  await expect(page.getByRole("textbox", { name: "Ask LittlePress" })).toBeVisible();
  // The page picker is in the menu; no reload between the pages.
  await menu.click();
  await page.getByRole("combobox", { name: "Choose page" }).click();
  await page.getByRole("option", { name: "Report", exact: true }).click();
  await expect(page).toHaveURL(/\/playground\/flow\/report/);
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(leftOver).toHaveCount(0);
  await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Options", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  // A surface in the bar, with the menu open.
  await menu.click();
  await page.getByRole("link", { name: "Atlas" }).click();
  await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
  await expect(leftOver).toHaveCount(0);
  await page.locator(".widget-primitive-link").first().click();
  await expect(page).toHaveURL(/#\/c\//);
  await page.goBack();
  await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
  // Back to another page, with the menu open.
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await page.goBack();
  await expect(page).toHaveURL(/\/playground\/flow\/report/);
  await expect(leftOver).toHaveCount(0);
  await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Options", exact: true })).toBeVisible();
});

test("Tailwind's reset reaches every tool page and the report contents stay numbered", async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
  await page.goto(reportPresetPath());
  const toc = page.locator(".report-toc ol");
  await expect(toc).toBeVisible();
  const listStyle = (selector: string) => page.locator(selector).first().evaluate((element) => getComputedStyle(element).listStyleType);
  // The contents list says it is numbered; a plain list keeps Preflight's reset (no browser
  // defaults are brought back for the tool's pages).
  expect(await listStyle(".report-toc ol")).toBe("decimal");
  expect(await listStyle(".report-preset-list ul")).toBe("none");
  await page.goto("/atlas/#/browse/all/components");
  const tags = page.locator("ul.platforms").first();
  await expect(tags).toBeVisible();
  expect(await tags.evaluate((element) => getComputedStyle(element).listStyleType)).toBe("none");
});
