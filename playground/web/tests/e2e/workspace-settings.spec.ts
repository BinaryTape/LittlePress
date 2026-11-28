import { expect, test } from "@playwright/test";

for (const width of [1440, 1024, 390]) {
  test(`global settings dialog and language persistence at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/playground");
    const trigger = page.locator(".workspace-settings-trigger");
    // On a narrow window Settings is at the foot of the menu, and focus returns to the menu button.
    const menu = page.locator(".workspace-menu-button");
    const returnsTo = width <= 900 ? menu : trigger;
    if (width <= 900) await menu.click();
    await trigger.click();
    // By name: on a narrow window the menu it was opened from may still be fading out.
    const dialog = page.getByRole("dialog", { name: /^(Settings|设置)$/ });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator(".workspace-settings-close")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.locator("#workspace-interface-language")).toBeFocused();
    await dialog.locator("#workspace-interface-language").selectOption("zh");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
    await expect(dialog.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(dialog.locator("#workspace-appearance")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(dialog.locator(".workspace-settings-close")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(dialog.locator("#workspace-appearance")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(returnsTo).toBeFocused();
    await page.getByRole("link", { name: "Atlas" }).click();
    await expect(page).toHaveURL(/\/atlas\/$/);
    if (width <= 900) await menu.click();
    await trigger.click();
    await expect(dialog.locator("#workspace-interface-language")).toHaveValue("zh");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  });
}

for (const width of [1440, 390]) {
  test(`Settings holds the language and the appearance, which survives a reload at ${width}px`, async ({ page }) => {
    // Seeded once: a record saved before Appearance existed, which follows the system.
    await page.addInitScript(() => {
      if (!localStorage.getItem("lp-workspace-preferences-v1")) localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" }));
    });
    await page.emulateMedia({ colorScheme: "light" });
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/playground");
    const html = page.locator("html");
    await expect(html).not.toHaveClass(/\bdark\b/);
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(html).toHaveClass(/\bdark\b/);
    await page.emulateMedia({ colorScheme: "light" });
    await expect(html).not.toHaveClass(/\bdark\b/);
    // Settings is the only entry at the foot of the rail or the menu.
    if (width <= 900) await page.locator(".workspace-menu-button").click();
    await expect(page.getByRole("button", { name: "Language" })).toHaveCount(0);
    await page.locator(".workspace-settings-trigger").click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await expect(dialog.locator("#workspace-appearance")).toHaveValue("system");
    await dialog.locator("#workspace-appearance").selectOption("dark");
    await expect(html).toHaveClass(/\bdark\b/);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(33, 33, 33)");
    await dialog.locator("#workspace-interface-language").selectOption("zh");
    await page.keyboard.press("Escape");
    await page.reload();
    await expect(html).toHaveClass(/\bdark\b/);
    await expect(html).toHaveAttribute("lang", "zh-Hans");
    // The docs' address is the same in both languages: their page follows the interface language.
    await expect(page.getByRole("link", { name: "文档" })).toHaveAttribute("href", "/docs");
    // A light choice wins over a dark system.
    await page.emulateMedia({ colorScheme: "dark" });
    if (width <= 900) await page.locator(".workspace-menu-button").click();
    await page.locator(".workspace-settings-trigger").click();
    await page.locator("#workspace-appearance").selectOption("light");
    await expect(html).not.toHaveClass(/\bdark\b/);
  });
}

test("interface language and Atlas preview language are independent", async ({ page }) => {
  test.skip(!process.env.LITTLEPRESS_ATLAS_TEST_URL, "Requires the local Atlas service");
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" })));
  await page.goto("/atlas/");
  const preview = page.getByRole("group", { name: "Preview language" });
  await preview.getByRole("button", { name: "EN" }).click();
  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "预览语言" }).getByRole("button", { name: "EN" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
  await page.getByRole("group", { name: "预览语言" }).getByRole("button", { name: "中文" }).click();
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
  await expect(page.locator("#view [data-lang]").first()).toHaveAttribute("data-lang", "zh");
});

test("changing the interface language redraws Atlas in place and keeps it scrollable", async ({ page }) => {
  test.skip(!process.env.LITTLEPRESS_ATLAS_TEST_URL, "Requires the local Atlas service");
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" })));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/atlas/#/c/M10");
  await expect(page.locator(".d-head h1")).toBeVisible();
  await expect(page.locator(".d-head h1")).not.toContainText("网格");
  await page.evaluate(() => window.scrollTo(0, 600));
  // What the reader looks at: the demo's frame, which no translation moves by itself.
  const frameTop = () => page.locator(".demo-block .atlas-device-preview").first().evaluate((element) => Math.round(element.getBoundingClientRect().top));
  const before = await frameTop();
  const reloads: string[] = [];
  page.on("request", request => { if (request.url().includes("/api/lab/")) reloads.push(request.url()); });
  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await page.keyboard.press("Escape");
  await expect(page.locator(".d-head h1")).toContainText("网格");
  // Only the words change, so nothing is fetched again and the page is not reloaded; the text
  // above may get shorter or longer, and the browser keeps the demo where the reader had it.
  expect(reloads).toEqual([]);
  expect(Math.abs(await frameTop() - before)).toBeLessThanOrEqual(2);
  expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(400);
  await page.mouse.move(1200, 500);
  const scrolled = await page.evaluate(() => window.scrollY);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(scrolled);
});

test("same-origin tabs receive the shared interface language", async ({ page, context }) => {
  await page.goto("/playground");
  const other = await context.newPage();
  await other.goto("/");
  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await expect(other.locator("html")).toHaveAttribute("lang", "zh-Hans");
  await other.close();
});
