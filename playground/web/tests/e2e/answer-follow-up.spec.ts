import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";

const fixturePath = new URL("../../../../ui-foundation/surface/contracts/fixtures/renderer/follow-up.json", import.meta.url);

async function open(page: Page, mode = "accept") {
  await page.goto(`/tests/fixtures/follow-up-host.html?mode=${mode}`);
  await expect(page.getByRole("heading", { name: "Weekend in Kyoto" })).toBeVisible();
}

test("a supported suggestion sends the exact question on keyboard activation", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await open(page);
  const button = page.getByRole("button", { name: "Show train options" });
  await expect(button).toBeEnabled();
  await expect(page.locator("body")).not.toHaveAttribute("data-event");
  await page.locator("main").screenshot({ path: info.outputPath("supported.png"), animations: "disabled" });
  await button.focus();
  await button.press("Enter");
  const fixture = JSON.parse(await readFile(fixturePath, "utf8"));
  await expect(page.locator("body")).toHaveAttribute("data-event", JSON.stringify(fixture.event));
});

test("unavailable suggestions have no button semantics or space", async ({ page }) => {
  await open(page, "body-only");
  const surface = page.locator(".a2ui-surface");
  const baseline = await surface.boundingBox();
  for (const mode of ["no-host", "decline"]) {
    await open(page, mode);
    await expect(page.getByText("Show train options")).toHaveCount(0);
    expect((await surface.boundingBox())?.height).toBe(baseline?.height);
  }
});

test("a suggestion is disabled while the answer streams", async ({ page }) => {
  await open(page, "streaming");
  const button = page.getByRole("button", { name: "Show train options" });
  await expect(button).toBeDisabled();
  await button.evaluate((node: HTMLButtonElement) => node.click());
  await expect(page.locator("body")).not.toHaveAttribute("data-event");
});
