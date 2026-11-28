import { expect, test } from "@playwright/test";

const address = "/playground/flow/chat-widget/relationship-graph";
const frameTitle = "Interactive device relationship graph";
test.use({ browserName: "webkit" });

  test("opening the preview directly reaches the first frame and supports reload", async ({ page }) => {
    await page.goto(address);
    await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible({ timeout: 12_000 });
    const frame = page.frameLocator(`iframe[title="${frameTitle}"]`);
    await frame.getByRole("button", { name: "Temperature sensor B", exact: true }).click();
    await expect(page.getByRole("combobox", { name: "Selected device", exact: true })).toHaveValue("device-B");
    await page.getByRole("textbox", { name: "Notes", exact: true }).fill("Keep this WebKit draft.");
    await page.getByRole("button", { name: "Reload graph", exact: true }).click();
    await expect(frame.getByRole("button", { name: "Temperature sensor B", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("textbox", { name: "Notes", exact: true })).toHaveValue("Keep this WebKit draft.");
    await page.getByRole("combobox", { name: "Example network", exact: true }).selectOption("large");
    await expect(page.locator('[data-relationship-graph-state="ready"]')).toBeVisible();
    await page.getByRole("combobox", { name: "Selected device", exact: true }).selectOption("device-X");
    const last = frame.getByRole("button", { name: "Sensor 24", exact: true });
    await expect(last).toHaveAttribute("aria-pressed", "true");
    await expect.poll(async () => {
      const outer = (await frame.locator("#viewport").boundingBox())!;
      const inner = (await last.boundingBox())!;
      return inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.width <= outer.x + outer.width && inner.y + inner.height <= outer.y + outer.height;
    }).toBe(true);
    await page.getByRole("combobox", { name: "Example network", exact: true }).selectOption("small");
    await expect(frame.getByRole("button", { name: "Temperature sensor B", exact: true })).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("combobox", { name: "Selected device", exact: true }).selectOption("device-B");
    const runningFrame = page.frames().find(frame => frame.parentFrame() && frame.url() === "about:srcdoc")!;
    await runningFrame.evaluate(() => { setTimeout(() => { throw new Error("WebKit graph recovery regression"); }, 0); });
    await expect(page.getByRole("alert")).toContainText("The graph could not run.");
    await page.getByRole("button", { name: "Retry graph", exact: true }).click();
    await expect(frame.getByRole("button", { name: "Temperature sensor B", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("textbox", { name: "Notes", exact: true })).toHaveValue("Keep this WebKit draft.");
    await page.screenshot({ path: "../../build/relationship-graph/webkit-ready.png", fullPage: true });
  });
