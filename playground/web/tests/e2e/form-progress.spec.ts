import { expect, test, type Page } from "@playwright/test";

// The shared LP-MDX form with `progress` (ui-foundation/surface/contracts/fixtures/renderer/form-progress.json)
// through the public renderer, without any backend or model.
async function openHost(page: Page, query = "") {
  await page.route(/\/form-progress-host(?:\?.*)?$/, route => route.fulfill({
    contentType: "text/html",
    body: `<html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import("/tests/fixtures/form-progress-host.tsx");
    </script></body></html>`,
  }));
  await page.goto(`/form-progress-host${query}`);
}

/** Every text the polite region takes from now on: what a screen reader would announce. */
async function recordAnnouncements(page: Page) {
  await page.locator(".lp-form [aria-live=polite]").evaluate(region => {
    const said: string[] = [];
    (window as unknown as { said: string[] }).said = said;
    new MutationObserver(() => said.push(region.textContent ?? "")).observe(region, { childList: true, characterData: true, subtree: true });
  });
  return () => page.evaluate(() => (window as unknown as { said: string[] }).said);
}

const shots = "../../build/form-progress";

test("progress counts required fields live and the submit stays a working, muted button until they are done", async ({ page }) => {
  await page.setViewportSize({ width: 560, height: 1100 });
  await openHost(page);
  const form = page.getByRole("form", { name: "Workshop sign-up" });
  const progress = form.locator(".lp-form-progress");
  const submit = form.getByRole("button", { name: "Register", exact: true });
  await expect(progress).toHaveText("Required 0/5");
  // Drawn for the eye; a screen reader reads the sentence in the polite region instead.
  await expect(progress).toHaveAttribute("aria-hidden", "true");
  await expect(form.locator("[aria-live=polite]")).toHaveText("0 of 5 required fields done");
  // Not disabled, and described by what is left; untouched fields show no error yet.
  await expect(submit).toBeEnabled();
  await expect(submit).toHaveAttribute("data-incomplete", "true");
  await expect(submit).toHaveAccessibleDescription("5 required fields left");
  await expect(form.locator(".lp-field-error")).toHaveCount(0);
  // The author disabled the referral code: it is not counted, so it is neither marked nor read as required.
  const code = form.getByRole("textbox", { name: "Referral code" });
  await expect(code).toBeDisabled();
  await expect(code).toHaveJSProperty("required", false);
  await expect(form.locator(".lp-field", { has: page.getByRole("textbox", { name: "Referral code" }) }).locator(".lp-field-label span[aria-hidden]")).toHaveCount(0);
  await expect(form.getByRole("textbox", { name: "Name", exact: true })).toHaveJSProperty("required", true);
  await expect(form.locator(".lp-field", { has: page.getByRole("textbox", { name: "Name", exact: true }) }).locator(".lp-field-label span[aria-hidden]")).toHaveText("*");

  const said = await recordAnnouncements(page);
  const name = form.getByRole("textbox", { name: "Name", exact: true });
  await name.pressSequentially("Ada Lovelace");
  await expect(progress).toHaveText("Required 1/5");
  // A malformed email is not done, and no keystroke inside a field is announced.
  const email = form.getByRole("textbox", { name: "Email", exact: true });
  await email.pressSequentially("ada@");
  await expect(progress).toHaveText("Required 1/5");
  await email.pressSequentially("example.com");
  await expect(progress).toHaveText("Required 2/5");
  expect(await said()).toEqual(["1 of 5 required fields done", "2 of 5 required fields done"]);
  await expect(submit).toHaveAccessibleDescription("3 required fields left");
  await page.locator(".a2ui-surface").screenshot({ path: `${shots}/web-partial.png`, animations: "disabled" });

  // A field its box shows counts as soon as it shows, and stops counting when it hides.
  const invoice = form.getByRole("checkbox", { name: "I need an invoice" });
  await invoice.check();
  await expect(progress).toHaveText("Required 2/6");
  await invoice.uncheck();
  await expect(progress).toHaveText("Required 2/5");
  expect((await said()).slice(2)).toEqual(["2 of 6 required fields done", "2 of 5 required fields done"]);

  // Pressing the muted button marks what is missing and moves focus to the first missing field.
  await submit.click();
  const date = form.getByRole("textbox", { name: "Date", exact: true });
  await expect(date).toBeFocused();
  await expect(date).toHaveAttribute("aria-invalid", "true");
  await expect(form.locator(".lp-field-error")).toHaveCount(3);
  await expect(page.getByLabel("Host calls")).toHaveText("0");
  // Enter reads the same result.
  await name.press("Enter");
  await expect(date).toBeFocused();
  await expect(page.getByLabel("Host calls")).toHaveText("0");

  await date.fill("2026-12-03");
  await form.getByRole("combobox", { name: "Track" }).selectOption("design");
  const terms = form.getByRole("checkbox", { name: "I accept the terms" });
  await terms.check();
  await expect(progress).toHaveText("Required 5/5");
  await expect(progress).toHaveAttribute("data-complete", "true");
  await expect(submit).not.toHaveAttribute("data-incomplete");
  await expect(submit).toHaveAccessibleDescription("");
  await page.locator(".a2ui-surface").screenshot({ path: `${shots}/web-complete.png`, animations: "disabled" });

  // A malformed optional field leaves the progress complete, but the submit still stops on it.
  const site = form.getByRole("textbox", { name: "Website" });
  await site.fill("not a link");
  await expect(progress).toHaveText("Required 5/5");
  await submit.click();
  await expect(site).toBeFocused();
  await expect(page.getByLabel("Host calls")).toHaveText("0");
  await site.fill("");
  await submit.click();
  await expect(page.getByLabel("Host calls")).toHaveText("1");
  expect(JSON.parse(await page.getByLabel("Host payload").textContent() ?? "{}")).toMatchObject({
    name: "Ada Lovelace", email: "ada@example.com", date: "2026-12-03", track: "design", terms: true,
  });
});

test("an unchecked required checkbox is the one missing field", async ({ page }) => {
  await openHost(page);
  const form = page.getByRole("form", { name: "Workshop sign-up" });
  await form.getByRole("textbox", { name: "Name", exact: true }).fill("Ada");
  await form.getByRole("textbox", { name: "Email", exact: true }).fill("ada@example.com");
  await form.getByRole("textbox", { name: "Date", exact: true }).fill("2026-12-03");
  await form.getByRole("combobox", { name: "Track" }).selectOption("code");
  await expect(form.locator(".lp-form-progress")).toHaveText("Required 4/5");
  const submit = form.getByRole("button", { name: "Register", exact: true });
  await expect(submit).toHaveAccessibleDescription("1 required field left");
  await submit.click();
  await expect(form.getByRole("checkbox", { name: "I accept the terms" })).toBeFocused();
});

test("while the answer streams the submit is truly unavailable", async ({ page }) => {
  await openHost(page, "?streaming");
  const form = page.getByRole("form", { name: "Workshop sign-up" });
  await expect(form.locator(".lp-form-progress")).toHaveText("Required 0/5");
  const submit = form.getByRole("button", { name: "Register", exact: true });
  await expect(submit).toBeDisabled();
  await expect(submit).not.toHaveAttribute("data-incomplete");
  // Held only while the answer streams, a required field keeps its mark.
  const name = form.getByRole("textbox", { name: "Name", exact: true });
  await expect(name).toBeDisabled();
  await expect(name).toHaveJSProperty("required", true);
  await expect(form.locator(".lp-field", { has: page.getByRole("textbox", { name: "Name", exact: true }) }).locator(".lp-field-label span[aria-hidden]")).toHaveText("*");
});

test("progress and the button description follow the surface language", async ({ page }) => {
  await openHost(page, "?zh");
  const form = page.getByRole("form", { name: "Workshop sign-up" });
  await expect(form.locator(".lp-form-progress")).toHaveText("必填 0/5");
  await expect(form.locator("[aria-live=polite]")).toHaveText("必填项已完成 0 项，共 5 项");
  await expect(form.getByRole("button", { name: "Register", exact: true })).toHaveAccessibleDescription("还有 5 项必填");
});
