import { expect, test } from "@playwright/test";

// Host-written forms that only a refresh or a hand-written A2UI produce, without any backend or model.
test.beforeEach(async ({ page }) => {
  await page.route("**/stale-drafts-host", route => route.fulfill({
    contentType: "text/html",
    body: `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import("/tests/fixtures/stale-drafts-host.tsx");
    </script></body></html>`,
  }));
  await page.goto("/stale-drafts-host");
});

test("discarding a stale choice returns to the Host's value and releases the form", async ({ page }) => {
  await page.getByRole("radio", { name: "Team", exact: true }).check();
  await page.getByRole("button", { name: "Host refresh", exact: true }).click();
  const submit = page.getByRole("button", { name: "Confirm plan", exact: true });
  await expect(submit).toBeDisabled();
  // The Host's <output> counters are status regions too.
  const paused = page.getByRole("status").filter({ hasText: "Related submissions are paused" });
  await expect(paused).toBeVisible();
  // No option is left to pick, so the field names no choice and the status offers the discard.
  await expect(page.getByText("This selection is no longer available.", { exact: true })).toBeVisible();
  await page.locator(".a2ui-surface").first().screenshot({ path: "../../build/widget-controls/stale-draft-status.png", animations: "disabled" });
  await page.getByRole("button", { name: "Discard my changes", exact: true }).click();
  await expect(paused).toHaveCount(0);
  await expect(page.getByRole("radio", { name: "Starter", exact: true })).toBeChecked();
  // Starter is disabled, so focus moves to the submit the discard released.
  await expect(submit).toBeFocused();
  await submit.click();
  await expect(page.getByLabel("Host calls")).toHaveText("1");
  await expect(page.getByLabel("Host payload")).toHaveText('{"value":"a"}');
});

// A fieldId is unique only within its form, so the discard must not land in another form.
test("discarding in one form keeps focus in that form when another form shares the field ID", async ({ page }) => {
  const surface = page.locator(".a2ui-surface", { has: page.getByRole("button", { name: "Confirm A", exact: true }) });
  await surface.getByRole("radio", { name: "Plus", exact: true }).check();
  await page.getByRole("button", { name: "Host refresh", exact: true }).click();
  await surface.getByRole("button", { name: "Discard my changes", exact: true }).click();
  await expect(surface.getByRole("button", { name: "Confirm A", exact: true })).toBeFocused();
  await expect(surface.getByRole("radio", { name: "Basic", exact: true })).toBeChecked();
});

test("a keyboard discard of a removed field keeps focus in its form and announces the discard", async ({ page }) => {
  const surface = page.locator(".a2ui-surface", { has: page.getByRole("button", { name: "Send", exact: true }) });
  await surface.getByRole("textbox", { name: "Name", exact: true }).fill("Edited name");
  await page.getByRole("button", { name: "Host refresh", exact: true }).click();
  await surface.getByRole("button", { name: "Discard my changes", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(surface.getByRole("button", { name: "Send", exact: true })).toBeFocused();
  await expect(surface.getByRole("status")).toHaveText("Your changes were discarded.");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Host payload")).toHaveText('{"n":"Host name"}');
});

test("a discard with no form left keeps focus on the surface", async ({ page }) => {
  const surface = page.locator(".a2ui-surface", { has: page.getByRole("button", { name: "Save nickname", exact: true }) });
  await surface.getByRole("textbox", { name: "Nickname", exact: true }).fill("Edited");
  await page.getByRole("button", { name: "Host refresh", exact: true }).click();
  await expect(surface.getByRole("button", { name: "Save nickname", exact: true })).toBeDisabled();
  await surface.getByRole("button", { name: "Discard my changes", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(surface).toBeFocused();
  await expect(surface.getByRole("status")).toHaveText("Your changes were discarded.");
  await expect(surface.getByRole("button", { name: "Save nickname", exact: true })).toBeEnabled();
});
