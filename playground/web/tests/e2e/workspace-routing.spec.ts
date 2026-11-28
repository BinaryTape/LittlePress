import { expect, test } from "@playwright/test";

test("workspace routes share identity and Atlas uses host history", async ({ page }) => {
  test.skip(!process.env.LITTLEPRESS_ATLAS_TEST_URL, "Requires the local Atlas service");
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" })));
  await page.goto("/playground");
  const startedAt = await page.evaluate(() => performance.timeOrigin);
  const identity = page.getByRole("navigation", { name: "Workspace navigation" });
  const before = await identity.boundingBox();
  await identity.getByRole("link", { name: "Atlas" }).click();
  await expect(page).toHaveURL(/\/atlas\/$/);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(startedAt);
  expect(await identity.boundingBox()).toEqual(before);
  await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
  const historyLength = await page.evaluate(() => history.length);
  await page.getByRole("group", { name: "Available in" }).getByRole("checkbox", { name: "Chat Widget" }).click();
  await expect(page).toHaveURL(/\/atlas\/#\/browse\/chat-widget\/components$/);
  expect(await page.evaluate(() => history.length)).toBe(historyLength + 1);
  await page.getByRole("link", { name: "S14 MetricRow", exact: true }).click();
  await expect(page).toHaveURL(/\/atlas\/#\/c\/S14$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/atlas\/#\/browse\/chat-widget\/components$/);
  await expect(page.locator("#view h1")).toHaveText("Chat Widget");
  await page.goForward();
  await expect(page.locator("#view h1")).toContainText("MetricRow");
  await page.reload();
  await expect(page.locator("#view h1")).toContainText("MetricRow");
  await expect(page.getByRole("link", { name: "Calibrate in the production renderer" })).toHaveCount(0);
  // The logo leads back to the website's home page.
  await expect(page.getByRole("link", { name: "LittlePress home" })).toHaveAttribute("href", /^http:\/\/localhost:5176\/en$/);
});

test("the current surface's icon stays on the page", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" })));
  for (const path of ["/playground/flow/report", "/playground/flow/chat-widget"]) {
    await page.goto(path);
    const playground = page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("link", { name: "Playground", exact: true });
    await expect(playground).toHaveAttribute("aria-current", "page");
    const length = await page.evaluate(() => history.length);
    await playground.click();
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    expect(await page.evaluate(() => history.length)).toBe(length);
  }
});

test("the root address opens the Playground", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" })));
  await page.goto("/");
  await expect(page).toHaveURL(/\/playground\/flow\/chat-widget$/);
  await expect(page.getByRole("navigation", { name: "Workspace navigation" }).getByRole("link", { name: "Playground", exact: true })).toHaveAttribute("aria-current", "page");
});
