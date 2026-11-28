import { expect, test } from "@playwright/test";

// This Host renders a chip and an icon whose tone is bound to data, then sends the data update
// a partner would send through `data-updates`. No backend or model is involved.
test.beforeEach(async ({ page }) => {
  await page.route("**/status-tone-host", route => route.fulfill({
    contentType: "text/html",
    body: `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import("/tests/fixtures/status-tone-host.tsx");
    </script></body></html>`,
  }));
  await page.goto("/status-tone-host");
});

const colour = (locator: import("@playwright/test").Locator) => locator.evaluate(element => getComputedStyle(element).color);

test("a data update recolours a bound status chip and icon and swaps the chip's default icon", async ({ page }) => {
  const surface = page.locator(".a2ui-surface");
  const chip = page.locator(".lp-chip");
  const icon = page.locator('[data-icon="plane"]');
  await expect(chip).toHaveText("On time");
  await expect(chip).toHaveClass(/\bpositive\b/);
  await expect(chip.locator("[data-icon]")).toHaveAttribute("data-icon", "circle-check");
  // The tone's icon is decoration, as an author's icon is: a screen reader reads the words.
  await expect(chip.locator("[data-icon]")).toHaveAttribute("aria-hidden", "true");
  await expect(icon).toHaveAttribute("data-tone", "positive");
  // The neutral pack's positive foreground, #175B37.
  expect(await colour(chip)).toBe("rgb(23, 91, 55)");
  expect(await colour(icon)).toBe("rgb(23, 91, 55)");
  await surface.screenshot({ path: "../../build/tone-bindings/web-refresh-before.png", animations: "disabled" });

  await page.getByRole("button", { name: "Send data update" }).click();
  await expect(chip).toHaveText("Delayed");
  await expect(chip).toHaveClass(/\bwarning\b/);
  await expect(chip.locator("[data-icon]")).toHaveAttribute("data-icon", "triangle-alert");
  await expect(chip.locator("[data-icon]")).toHaveAttribute("aria-hidden", "true");
  await expect(icon).toHaveAttribute("data-tone", "warning");
  // The neutral pack's warning foreground, #754006.
  expect(await colour(chip)).toBe("rgb(117, 64, 6)");
  expect(await colour(icon)).toBe("rgb(117, 64, 6)");
  await surface.screenshot({ path: "../../build/tone-bindings/web-refresh-after.png", animations: "disabled" });
});
