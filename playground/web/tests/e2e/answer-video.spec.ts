import { expect, test } from "@playwright/test";

const fixture = "/tests/fixtures/answer-video-host.html";

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 640 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("https://media.example.test/room-poster.webp", route => route.fulfill({
    path: new URL("../../public/samples/images/hotel-1.webp", import.meta.url).pathname,
    contentType: "image/webp",
  }));
});

test("plays through the accepting Host with only the video ID", async ({ page }, info) => {
  await page.goto(fixture);
  const button = page.getByRole("button", { name: "Play Room walkthrough" });
  await expect(button).toBeEnabled();
  await expect.poll(() => page.locator(".lp-media img").evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(page.locator("body")).not.toHaveAttribute("data-event");
  await page.locator("main").screenshot({ path: info.outputPath("play.png"), animations: "disabled" });
  await button.focus();
  await button.press("Enter");
  await expect(page.locator("body")).toHaveAttribute("data-event", JSON.stringify({
    name: "playVideo", payload: { id: "clip.room-tour" },
  }));
});

test("opens only the valid HTTPS fallback when the Host declines playback", async ({ page }) => {
  await page.goto(`${fixture}?mode=decline`);
  await page.getByRole("button", { name: "Open Room walkthrough" }).click();
  await expect(page.locator("body")).toHaveAttribute("data-event", JSON.stringify({
    name: "openUrl", payload: { url: "https://media.example.test/room-tour" },
  }));
  await page.goto(`${fixture}?mode=invalid-urls`);
  await expect(page.getByText("Room walkthrough")).toBeVisible();
  await expect(page.getByRole("button")).toHaveCount(0);
  await expect(page.locator(".lp-media img")).toHaveCount(0);
});

test("keeps the video action locked during streaming", async ({ page }) => {
  await page.goto(`${fixture}?mode=streaming`);
  const button = page.getByRole("button", { name: "Play Room walkthrough" });
  await expect(button).toBeDisabled();
  await button.evaluate((element: HTMLButtonElement) => element.click());
  await expect(page.locator("body")).not.toHaveAttribute("data-event");
});
