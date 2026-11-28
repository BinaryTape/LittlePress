import { expect, test, type Page } from "@playwright/test";

async function chooseAegis(page: Page) {
  await page.getByRole("combobox", { name: "Choose page", exact: true }).click();
  await page.getByRole("option", { name: "Aegis", exact: true }).click();
}

for (const width of [1440, 390]) test(`both delivered games belong to Aegis at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: 1100 });
  await page.goto("/playground/flow/chat-widget");
  if (width === 390) await page.getByRole("button", { name: "Expand navigation", exact: true }).click();
  await expect(page.getByRole("button", { name: "Neon Breaker", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Snake Garden", exact: true })).toHaveCount(0);
  await chooseAegis(page);
  for (const [id, title, start] of [["neon-breaker", "Neon Breaker", "Start"], ["snake", "Snake Garden", "Start / continue"]]) {
    const entry = page.getByRole("button", { name: title, exact: true });
    if (width === 390 && !await entry.isVisible()) await page.getByRole("button", { name: "Expand navigation", exact: true }).click();
    await entry.click();
    await expect(page).toHaveURL(new RegExp(`/playground/aegis\\?example=${id}$`));
    await expect(page.getByRole("heading", { name: "Aegis", exact: true })).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: "Ask LittlePress", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Run", exact: true })).toHaveCount(0);
    const frame = page.frameLocator("iframe");
    const canvas = frame.locator("canvas");
    await expect(frame.getByRole("button", { name: start, exact: true })).toBeVisible({ timeout: 25_000 });
    if (id === "neon-breaker") {
      const before = await canvas.evaluate(node => node.toDataURL());
      await frame.getByRole("button", { name: "Paddle · arrows or drag", exact: true }).focus();
      await page.keyboard.press("ArrowRight");
      await expect.poll(() => canvas.evaluate(node => node.toDataURL())).not.toBe(before);
    }
    await frame.getByRole("button", { name: start, exact: true }).click();
    await expect(frame.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
    const before = await canvas.evaluate(node => node.toDataURL());
    await page.waitForTimeout(300);
    expect(await canvas.evaluate(node => node.toDataURL())).not.toBe(before);
    await frame.getByRole("button", { name: "Pause", exact: true }).click();
    await expect(frame.locator(".lp-summary")).toContainText("paused");
    await page.waitForTimeout(100);
    const paused = await canvas.evaluate(node => node.toDataURL());
    await page.waitForTimeout(300);
    expect(await canvas.evaluate(node => node.toDataURL())).toBe(paused);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.screenshot({ path: testInfo.outputPath(`${id}-${width}.png`) });
    await page.getByRole("button", { name: "Restart game", exact: true }).click();
    await expect(frame.getByRole("button", { name: start, exact: true })).toBeVisible({ timeout: 25_000 });
    await expect(frame.locator(".lp-summary")).toContainText("Score 0");
  }
});

test("Aegis keeps City walk and Pelican alongside the games, separate from Widget", async ({ page }) => {
  await page.goto("/playground/aegis?example=neon-breaker");
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Start", exact: true })).toBeVisible({ timeout: 25_000 });
  await page.getByRole("button", { name: "City walk", exact: true }).click();
  await expect(page.getByRole("heading", { name: "A day in Kyoto", exact: true })).toBeVisible();
  await page.frameLocator("iframe").getByRole("button", { name: "Explore & plan this stop", exact: true }).click();
  await page.getByRole("button", { name: "Add to my day", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "1 of 3 stops planned" })).toBeVisible();
  await page.getByRole("button", { name: "Pelican Rider", exact: true }).click();
  await expect(page.locator("iframe[title='Pelican Rider, a sandboxed Aegis program']")).toBeVisible();
  await page.getByRole("combobox", { name: "Choose page", exact: true }).click();
  await page.getByRole("option", { name: "Widget", exact: true }).click();
  await page.getByRole("button", { name: "Flight status", exact: true }).click();
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Ask LittlePress", exact: true })).toHaveValue(/SQ 318/);
  await expect(page.getByRole("button", { name: "Snake Garden", exact: true })).toHaveCount(0);
});

test("old Widget game links open Aegis and retain their example on reload and browser navigation", async ({ page }) => {
  await page.goto("/playground/flow/chat-widget?example=snake&lang=en");
  await expect(page).toHaveURL(/\/playground\/aegis\?example=snake/);
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Start / continue", exact: true })).toBeVisible({ timeout: 25_000 });
  await page.reload();
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Start / continue", exact: true })).toBeVisible({ timeout: 25_000 });
  await page.getByRole("button", { name: "Neon Breaker", exact: true }).click();
  await expect(page).toHaveURL(/example=neon-breaker$/);
  await page.goBack();
  await expect(page).toHaveURL(/example=snake/);
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Start / continue", exact: true })).toBeVisible({ timeout: 25_000 });
});

test("fixed Aegis games call no generation service and show no generation form", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/service/*", route => {
    requests++;
    return route.fulfill({ status: 503, body: "Unexpected generation service request" });
  });
  await page.goto("/playground/aegis?example=neon-breaker");
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Start", exact: true })).toBeVisible({ timeout: 25_000 });
  await expect(page.getByRole("textbox", { name: "What would you like to try?", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Generate", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Options", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Run", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Restart game", exact: true }).click();
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Start", exact: true })).toBeVisible({ timeout: 25_000 });
  expect(requests).toBe(0);
});

test("examples still read their files when the app answers only browsers with its cookie", async ({ page, context, baseURL }) => {
  // A reverse proxy in front of the app may answer only browsers that carry its cookie: a file
  // request without the browser's cookies gets 401. Stand in for that gate on the Host's reads.
  await context.addCookies([{ name: "lp_test_signed_in", value: "1", url: baseURL! }]);
  const refused: string[] = [];
  await page.route("**/program-assets/example/**", async route => {
    if ((await route.request().allHeaders()).cookie?.includes("lp_test_signed_in=1")) return route.continue();
    refused.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 401, body: "" });
  });
  await page.goto("/playground/aegis?example=snake");
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Start / continue", exact: true })).toBeVisible({ timeout: 25_000 });
  await page.getByRole("button", { name: "City walk", exact: true }).click();
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Explore & plan this stop", exact: true })).toBeVisible({ timeout: 25_000 });
  expect(refused).toEqual([]);
});

test("a deployment without a separate program origin runs the requested example inline", async ({ page }) => {
  const assets: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/program-assets/")) assets.push(request.url());
  });
  await page.goto("/playground/aegis?example=snake");
  await expect(page.frameLocator("iframe").getByRole("button", { name: "Start / continue", exact: true })).toBeVisible({ timeout: 25_000 });
  await expect(page.locator("iframe")).toHaveAttribute("sandbox", "allow-scripts");
  await expect(page.locator("iframe")).toHaveAttribute("srcdoc", /data-lp-bootstrap/);
  await expect(page.getByRole("button", { name: "Pelican Rider", exact: true })).toBeVisible();
  for (const title of ["City walk", "Neon Breaker", "Snake Garden"])
    await expect(page.getByRole("button", { name: title, exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/playground\/aegis\?example=snake$/);
  const origin = new URL(page.url()).origin;
  expect(assets.length).toBeGreaterThan(0);
  expect(assets.every(url => new URL(url).origin === origin)).toBe(true);
});
