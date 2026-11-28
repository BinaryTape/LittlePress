import { expect, test } from "@playwright/test";

// The partner docs inside the workspace (src/docs): from the rail's Docs icon, in the interface
// language, with the docs' own rail, links between pages, code tabs that remember a language,
// search, On this page, Copy Markdown, and a link from the website that names its language.

const english = () => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" }));
const pages = ["", "/quickstart", "/input", "/numbers", "/display"];

test("the Docs icon opens the first page, and the docs' rail moves between pages", async ({ page }) => {
  await page.addInitScript(english);
  await page.goto("/playground");
  await page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("link", { name: "Docs" }).click();
  await expect(page).toHaveURL(/\/docs$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("LittlePress Overview");
  await expect(page.getByRole("link", { name: "Docs", exact: true }).first()).toHaveAttribute("aria-current", "page");
  const pages = page.getByRole("navigation", { name: "Docs pages" });
  await expect(pages.getByRole("link", { name: "LittlePress Overview" })).toHaveAttribute("aria-current", "page");
  await pages.locator('a[href="/docs/report/quickstart"]').click();
  await expect(page).toHaveURL(/\/docs\/report\/quickstart$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quickstart");
  await expect(page).toHaveTitle("Quickstart · LittlePress Docs");
  // The Docs icon marks where the reader is; it does not leave the page.
  await page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("link", { name: "Docs" }).click();
  await expect(page).toHaveURL(/\/docs\/report\/quickstart$/);
  // Back returns to the first page without a reload.
  await page.goBack();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("LittlePress Overview");
});

test("a link written as a file opens that page at its heading", async ({ page }) => {
  await page.addInitScript(english);
  await page.goto("/docs/report/quickstart");
  await page.getByRole("article").getByRole("link", { name: "Errors", exact: true }).click();
  await expect(page).toHaveURL(/\/docs\/reference\/api#errors$/);
  await expect(page.getByRole("heading", { name: "Errors", level: 2 })).toBeInViewport();
});

test("choosing a language in one code block switches every block of that group, and is kept", async ({ page }) => {
  await page.addInitScript(english);
  await page.goto("/docs/report/quickstart");
  const python = page.getByRole("tab", { name: "Python", exact: true });
  await python.first().click();
  for (const tab of await python.all()) await expect(tab).toHaveAttribute("aria-selected", "true");
  // The other group (operating system) keeps its own choice.
  await expect(page.getByRole("tab", { name: "macOS / Linux" })).toHaveAttribute("aria-selected", "true");
  // TypeScript is the first tab on no page, so seeing it chosen on others means the choice carried
  // over, also after a reload.
  await page.getByRole("tab", { name: "TypeScript", exact: true }).first().click();
  for (const path of ["/input", "/display"]) {
    await page.goto(`/docs/report${path}`);
    await page.reload();
    await expect(page.getByRole("tab", { name: "TypeScript", exact: true }).first()).toHaveAttribute("aria-selected", "true");
  }
});

test("docs stay in English when the interface language changes, mark English nav/search/TOC as lang=en, and strip ?lang=", async ({ page }) => {
  await page.addInitScript(english);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto("/docs/report/quickstart");
  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/docs\/report\/quickstart$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "zh-Hans");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quickstart");
  await expect(page.getByRole("article")).toHaveAttribute("lang", "en");

  // Chinese UI labels keep zh-Hans while English docs navigation, TOC, and search results carry lang="en".
  const nav = page.getByRole("navigation", { name: "文档目录" });
  await expect(nav).not.toHaveAttribute("lang", "en");
  await expect(nav.getByRole("link", { name: "Quickstart" }).first()).toHaveAttribute("lang", "en");
  const toc = page.getByRole("navigation", { name: "本页内容" });
  await expect(toc).not.toHaveAttribute("lang", "en");
  await expect(toc.locator("p").first()).toHaveText("本页内容");
  await expect(toc.locator("p").first()).not.toHaveAttribute("lang", "en");
  await expect(toc.getByRole("link").first()).toHaveAttribute("lang", "en");
  await page.getByRole("searchbox", { name: "搜索文档" }).fill("errors");
  const results = page.getByRole("list", { name: "搜索结果" });
  await expect(results).not.toHaveAttribute("lang", "en");
  await expect(results.getByRole("link").first()).toHaveAttribute("lang", "en");

  await page.goto("/docs/reference/api?lang=en");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("API reference");
  await expect(page).toHaveURL(/\/docs\/reference\/api$/);
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
});

test("a link with ?lang= and a heading hash opens at that heading", async ({ page }) => {
  await page.addInitScript(english);
  await page.goto("/docs/reference/api?lang=zh-Hans#errors");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("API reference");
  await expect(page).toHaveURL(/\/docs\/reference\/api#errors$/);
  const heading = page.getByRole("heading", { name: "Errors", level: 2 });
  await expect(heading).toBeInViewport();
  expect((await heading.boundingBox())!.y).toBeLessThan(80);
});

test("search finds pages and headings, and Copy Markdown hands over the page", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(english);
  await page.goto("/docs/report");
  await page.getByRole("searchbox", { name: "Search the docs" }).fill("errors");
  const results = page.getByRole("list", { name: "Search results" });
  await results.locator('a[href="/docs/reference/api#errors"]').click();
  await expect(page).toHaveURL(/\/docs\/reference\/api#errors$/);
  await expect(page.getByRole("searchbox", { name: "Search the docs" })).toHaveValue("");
  await page.getByRole("button", { name: "Copy Markdown" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied.startsWith("# API reference")).toBe(true);
  expect(copied).toContain("## Errors");
});

test("search also finds words in the text of a section", async ({ page }) => {
  await page.addInitScript(english);
  await page.goto("/docs/report");
  const search = page.getByRole("searchbox", { name: "Search the docs" });
  const results = page.getByRole("list", { name: "Search results" });
  // "401" appears only in the Errors table of the API reference and in a few sentences.
  await search.fill("401");
  const errors = results.locator('a[href="/docs/reference/api#errors"]');
  await expect(errors).toContainText("Errors");
  await expect(errors).toContainText("401");
  await errors.click();
  await expect(page).toHaveURL(/\/docs\/reference\/api#errors$/);
  await expect(page.getByRole("heading", { name: "Errors", level: 2 })).toBeInViewport();
  await search.fill("Idempotency-Key");
  await expect(results.locator('a[href^="/docs/reference/api#"]').first()).toBeVisible();
  // Words can sit in different parts of one section: its heading and its table.
  await search.fill("errors 401");
  await expect(results.locator('a[href="/docs/reference/api#errors"]')).toBeVisible();
  await search.fill("409 422");
  await expect(results.locator('a[href="/docs/reference/api#errors"]')).toBeVisible();
  // Results read as text, without Markdown's marks.
  for (const query of ["run id", "send the request"]) {
    await search.fill(query);
    await expect(results.getByRole("link").first()).toBeVisible();
    expect(await results.textContent(), query).not.toMatch(/\*\*|`|\\/);
  }
});

test("On this page marks the section a reader jumps to, the last ones included", async ({ page }) => {
  await page.addInitScript(english);
  for (const path of pages) {
    await page.goto(`/docs/report${path}`);
    const entries = page.getByRole("navigation", { name: "On this page" }).getByRole("link");
    await expect(entries.first()).toBeVisible();
    for (const entry of await entries.all()) {
      await entry.click();
      await expect(entry, `${path || "/"} ${await entry.textContent()}`).toHaveAttribute("aria-current", "location");
    }
  }
});

test("On this page marks the picked section on a page too short to scroll", async ({ page }) => {
  await page.addInitScript(english);
  await page.setViewportSize({ width: 1600, height: 3200 });
  await page.goto("/docs/report");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Report API");
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
  const entries = page.getByRole("navigation", { name: "On this page" }).getByRole("link");
  await expect(entries.first()).toHaveAttribute("aria-current", "location");
  for (const entry of await entries.all()) {
    await entry.click();
    await expect(entry, (await entry.textContent()) ?? "").toHaveAttribute("aria-current", "location");
  }
});

test("on a wide window the API tables keep field names whole", async ({ page }) => {
  await page.addInitScript(english);
  await page.goto("/docs/reference/api");
  await expect(page.locator("table code").first()).toBeVisible();
  // A name with no space or hyphen in it stays on one line.
  const split = await page.locator("table code").evaluateAll((codes) => codes
    .filter((code) => !/[\s-]/.test(code.textContent ?? "") && code.getClientRects().length > 1)
    .map((code) => code.textContent));
  expect(split).toEqual([]);
});

test("the tab's title names the docs page, and the app's title comes back after", async ({ page }) => {
  await page.addInitScript(english);
  await page.goto("/playground/flow/chat-widget");
  const appTitle = await page.title();
  const rail = page.getByRole("navigation", { name: "Workspace navigation" });
  await rail.getByRole("link", { name: "Docs" }).click();
  await expect(page).toHaveTitle("LittlePress Overview · LittlePress Docs");
  await rail.getByRole("link", { name: "Playground" }).click();
  await expect(page).toHaveTitle(appTitle);
});

test("when the docs' code cannot load, the page says so and the rail still works", async ({ page }) => {
  await page.addInitScript(english);
  await page.route(/\/src\/docs\/DocsApp\.tsx/, (route) => route.abort());
  await page.goto("/playground/flow/chat-widget");
  const rail = page.getByRole("navigation", { name: "Workspace navigation" });
  await rail.getByRole("link", { name: "Docs" }).click();
  await expect(page.getByRole("heading", { name: "The docs did not load." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
  await rail.getByRole("link", { name: "Playground" }).click();
  await expect(page).toHaveURL(/\/playground\/flow\/chat-widget$/);
});

test("an error inside the docs is not blamed on the network", async ({ page }) => {
  await page.addInitScript(english);
  await page.route(/\/src\/docs\/DocsApp\.tsx/, (route) => route.fulfill({ contentType: "text/javascript", body: "throw new Error('broken docs page');" }));
  await page.goto("/docs/report");
  await expect(page.getByRole("heading", { name: "Something went wrong on this docs page." })).toBeVisible();
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
});

test("an address whose #part cannot be read still opens the page", async ({ page }) => {
  await page.addInitScript(english);
  await page.goto("/docs/reference/api#%E0%A4%A");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("API reference");
  await page.mouse.wheel(0, 20000);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("API reference");
});

test("an address with no page says so and leads back to the docs", async ({ page }) => {
  await page.addInitScript(english);
  await page.goto("/docs/report/nothing-here");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This page does not exist.");
  await page.getByRole("link", { name: "Go to the docs' first page" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("LittlePress Overview");
});

test("on a phone the docs' rail is in the menu and closes when a page is picked", async ({ page }) => {
  await page.addInitScript(english);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/docs/report");
  // The docs load after the shell; their rail joins the menu once the page is there.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Report API");
  const menu = page.locator(".workspace-menu-button");
  await menu.click();
  await page.getByRole("navigation", { name: "Docs pages" }).getByRole("link", { name: "Display reports" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Display reports");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test("on a phone the menu opens on the page being read, and a result on that page closes it", async ({ page }) => {
  await page.addInitScript(english);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/docs/reference/api");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("API reference");
  const menu = page.locator(".workspace-menu-button");
  await menu.click();
  // Focus goes to the page being read, not into the search box (no keyboard over the list).
  await expect(page.getByRole("navigation", { name: "Docs pages" }).getByRole("link", { name: "API reference", exact: true })).toBeFocused();
  await page.getByRole("searchbox", { name: "Search the docs" }).fill("errors");
  await page.getByRole("list", { name: "Search results" }).locator('a[href="/docs/reference/api#errors"]').click();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  // The heading stops just below the 56 px bar.
  const heading = page.getByRole("heading", { name: "Errors", level: 2 });
  await expect(heading).toBeInViewport();
  const top = (await heading.boundingBox())!.y;
  expect(top).toBeGreaterThanOrEqual(56);
  expect(top).toBeLessThan(120);
});

test("no docs page scrolls sideways on a 320 px phone", async ({ page }) => {
  await page.addInitScript(english);
  await page.setViewportSize({ width: 320, height: 640 });
  for (const path of pages) {
    await page.goto(`/docs/report${path}`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path || "/").toBeLessThanOrEqual(320);
  }
});

test("on a phone, picking the page being read closes the menu and goes back to its top", async ({ page }) => {
  await page.addInitScript(english);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/docs/reference/api#errors");
  await expect(page.getByRole("heading", { name: "Errors", level: 2 })).toBeInViewport();
  const length = await page.evaluate(() => history.length);
  const menu = page.locator(".workspace-menu-button");
  await menu.click();
  await page.getByRole("navigation", { name: "Docs pages" }).getByRole("link", { name: "API reference", exact: true }).click();
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(page).toHaveURL(/\/docs\/reference\/api$/);
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  expect(await page.evaluate(() => history.length)).toBe(length);
});

test("on a phone, when the docs' code cannot load, the menu still holds the language and Settings", async ({ page }) => {
  await page.addInitScript(english);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(/\/src\/docs\/DocsApp\.tsx/, (route) => route.abort());
  await page.goto("/docs/report");
  await expect(page.getByRole("heading", { name: "The docs did not load." })).toBeVisible();
  const menu = page.locator(".workspace-menu-button");
  await menu.click();
  await expect(menu).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("button", { name: "Settings" })).toBeVisible();
});
