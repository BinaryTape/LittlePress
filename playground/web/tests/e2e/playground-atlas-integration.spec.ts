import { expect, test, type Page } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "en" })));
});

test("Atlas filter clicks share the page's history", async ({ page }) => {
  test.skip(!process.env.LITTLEPRESS_ATLAS_TEST_URL, "Requires the local Atlas service");

  await page.goto("/atlas/#/browse/report/components");
  await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();

  const filters = page.getByRole("group", { name: "Available in" });
  await filters.getByRole("checkbox", { name: "Chat Widget" }).click();
  await expect(page).toHaveURL(/\/atlas\/#\/browse\/chat-widget\+report\/components$/);
  await expect(page.getByRole("heading", { name: "In both Chat Widget and Report", exact: true })).toBeVisible();

  await page.goBack();
  await expect(page).toHaveURL(/\/atlas\/#\/browse\/report\/components$/);
  await expect(page.getByRole("heading", { name: "Report", exact: true })).toBeVisible();
  await expect(filters.getByRole("checkbox", { name: "Chat Widget" })).not.toBeChecked();
});

test("Atlas without a hash opens All components", async ({ page }) => {
  test.skip(!process.env.LITTLEPRESS_ATLAS_TEST_URL, "Requires the local Atlas service");

  await page.goto("/atlas/");
  await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
  await expect(page.getByRole("group", { name: "Available in" }).getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(page.locator("#browser-content-title")).toHaveText("Components");
  // The page is drawn in the Playground; there is no frame and no Atlas page of its own.
  await expect(page.locator("iframe")).toHaveCount(0);
});

test("Atlas says when its service is not running and recovers on Retry", async ({ page }) => {
  // The whole service is down: its data and the demo styles alike.
  let down = true;
  await page.route("**/atlas-lab/**", (route) => down ? route.abort("connectionrefused") : route.continue());
  await page.goto("/atlas/");
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Unable to load Atlas");
  await expect(alert).toContainText("Start the local Atlas service, then try again.");
  // Said once: no second notice about the demo styles while the page itself failed.
  await expect(page.getByText("The demo styles could not be read", { exact: false })).toHaveCount(0);
  test.skip(!process.env.LITTLEPRESS_ATLAS_TEST_URL, "Recovering needs the local Atlas service");
  down = false;
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("heading", { name: "All", exact: true })).toBeVisible();
  // The demos come back too, and the design tokens draw, without reloading the page.
  await expect(page.locator(".widget-primitive-preview .lp-preview-host").first()).toBeAttached();
  await expect(page.getByText("The demo styles could not be read", { exact: false })).toHaveCount(0);
  await page.goto("/atlas/#/design-tokens");
  await expect(page.getByRole("dialog", { name: "Design tokens" }).locator(".swatch").first()).toBeVisible();
});

test("a search applies to the page it was typed on", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/atlas/#/browse/all/components");
  const cards = page.locator(".widget-primitive-card");
  await expect(cards.first()).toBeVisible();
  const all = await cards.count();
  // On a narrow window the components and their search are in the menu.
  await page.locator(".workspace-menu-button").click();
  await page.getByRole("searchbox").fill("chart");
  await expect.poll(() => cards.count()).toBeLessThan(all);
  await page.keyboard.press("Escape");
  await cards.first().locator("a").click();
  await expect(page).toHaveURL(/#\/c\//);
  await page.goBack();
  // Back on the list, the folded-away search no longer hides cards.
  await expect.poll(() => cards.count()).toBe(all);
});

for (const [kind, body] of [["the Atlas service", { json: { error: { code: "token_required", message: "Enter the Playground token" } } }], ["a proxy in front of it", { contentType: "text/html", body: "<!doctype html><title>401</title>" }]] as const) {
  test(`a 401 from ${kind} asks for the Playground token and shows nothing of the catalogue`, async ({ page }) => {
    await page.route("**/atlas-lab/api/lab/**", (route) => route.fulfill({ status: 401, ...body }));
    await page.goto("/atlas/#/c/M1");
    const prompt = page.getByRole("dialog", { name: "Enter the Playground token" });
    await expect(prompt).toBeVisible();
    await expect(prompt.getByRole("button", { name: "Unlock" })).toBeDisabled();
    await expect(page.locator(".widget-primitive-card")).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Preview settings" })).toHaveCount(0);
    await expect(page).toHaveURL(/\/atlas\/#\/c\/M1$/);
  });
}
