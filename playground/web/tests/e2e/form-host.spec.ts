import { expect, test } from "@playwright/test";

// This Host exercises the public renderer handler without any backend or model.
test.beforeEach(async ({ page }) => {
  await page.route(/\/form-controls-host(?:\?.*)?$/, route => route.fulfill({
    contentType: "text/html",
    body: `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import("/tests/fixtures/form-controls-host.tsx");
    </script></body></html>`,
  }));
  await page.goto("/form-controls-host");
});

for (const inputType of ["textarea", "text", "integer"]) {
  test(`ordinary ${inputType} composition stays local through a Host rerender until committed`, async ({ page }) => {
    if (inputType !== "textarea") await page.goto(`/form-controls-host?single-line${inputType === "integer" ? "&integer" : ""}`);
    const completed = inputType === "integer" ? "12" : "你";
    const note = page.getByRole("textbox", { name: "Your note", exact: true });
    const changes = page.getByLabel("Input changes");
    await expect(note).toBeVisible();
    await expect(changes).toHaveText("[]");
    await note.dispatchEvent("compositionstart");
    await note.fill("ni");
    await expect(note).toHaveValue("ni");
    await expect(changes).toHaveText("[]");
    await page.getByRole("button", { name: "Toggle preview mode" }).click();
    await expect(note).toHaveValue("ni");
    await note.fill(completed);
    await note.dispatchEvent("compositionend", { data: completed });
    await expect(note).toHaveValue(completed);
    await expect(changes).toContainText(`"value":"${completed}"`);
    await note.dispatchEvent("input", { data: completed, inputType: "insertCompositionText", isComposing: false });
    expect(JSON.parse((await changes.textContent())!)).toHaveLength(1);
    await note.fill(inputType === "integer" ? "13" : "你好");
    expect(JSON.parse((await changes.textContent())!)).toHaveLength(2);
  });
}

test("a pending form blocks duplicate submits and a rejected Host action preserves its draft", async ({ page }) => {
  const note = page.getByRole("textbox", {name: "Your note", exact: true});
  await note.fill("A note to preserve after a failed submit");
  await page.getByRole("tab", {name: "Preferences", exact: true}).click();
  await page.getByRole("checkbox", {name: "Accept terms", exact: true}).check();
  const submit = page.getByRole("button", {name: "Register", exact: true});
  await submit.click();
  await expect(submit).toBeDisabled();
  await expect(page.getByLabel("Host calls")).toHaveText("1");
  await expect(page.locator('[data-action-status="failed"] [role="status"]')).toContainText("Submission failed");
  await page.getByRole("tab", {name: "Session", exact: true}).click();
  await expect(note).toHaveValue("A note to preserve after a failed submit");
  await submit.click();
  await expect(page.getByLabel("Host calls")).toHaveText("2");
  await expect(submit).toBeEnabled();
  await expect(page.locator('[data-action-status="failed"]')).toHaveCount(0);
  await expect(page.getByLabel("Host payload")).toContainText('"accepted":true');
  await page.getByRole("button", {name: "Toggle preview mode"}).click();
  await expect(page.locator(".a2ui-surface")).toHaveAttribute("data-mode", "dark");
  await page.screenshot({path: "../../build/widget-controls/form-dark-host.png"});
});

test("an appended section preserves the active input, draft and selection", async ({ page }) => {
  const note = page.getByRole("textbox", { name: "Your note", exact: true });
  await note.fill("Keep this draft");
  await note.evaluate(el => el.setAttribute("data-original-input", "yes"));
  await page.getByRole("button", { name: "Stream details", exact: true }).click();
  await note.focus();
  await note.press("Home");
  await note.press("ArrowRight");
  await expect(page.getByRole("heading", { name: "Additional details" })).toBeVisible();
  await expect(note).toBeFocused();
  await expect(note).toHaveValue("Keep this draft");
  await expect(note).toHaveAttribute("data-original-input", "yes");
  expect(await note.evaluate(el => (el as HTMLTextAreaElement).selectionStart)).toBe(1);
});

for (const pack of ["editorial", "minimal", "system", "m3"]) {
  for (const width of [390, 900]) {
    test(`${pack} form styles preserve input and keyboard states at ${width}px`, async ({page}) => {
      await page.setViewportSize({width, height: 1000});
      await page.getByRole("combobox", {name: "Style pack"}).selectOption(pack);
      const surface = page.locator('.a2ui-surface');
      await expect(surface).toHaveAttribute('data-pack', pack);
      const note = page.getByRole('textbox', {name: 'Your note', exact: true});
      const content = '希望了解交互设计与可访问性。\nDonaudampfschifffahrtsgesellschaft — keep all of this text.';
      await note.fill(content);
      const language = page.getByRole('combobox', {name: 'Language', exact: true});
      await language.selectOption('zh');
      if (width <= 600) {
        expect((await language.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        expect(await language.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
      }
      await surface.screenshot({path: `../../build/widget-controls/${pack}-fields-${width}.png`});
      await page.getByRole('button', {name: 'Register', exact: true}).click();
      const consent = page.getByRole('checkbox', {name: 'Accept terms', exact: true});
      await expect(consent).toBeFocused();
      await consent.check();
      await page.getByRole('checkbox', {name: 'Native', exact: true}).check();
      const slider = page.getByRole('slider', {name: 'Experience', exact: true});
      await slider.focus();
      await page.keyboard.press('ArrowRight');
      await expect(slider).toHaveValue('3');
      await expect(slider).toHaveCSS('--lp-range-progress', '30%');
      await expect(slider).toHaveCSS('outline-style', 'solid');
      const fits = await surface.evaluate(el => el.scrollWidth <= el.clientWidth + 1);
      expect(fits).toBe(true);
      await surface.screenshot({path: `../../build/widget-controls/${pack}-choices-${width}.png`});
      await page.getByRole('button', {name: 'Toggle preview mode'}).click();
      await expect(surface).toHaveAttribute('data-mode', 'dark');
      await expect(consent).toBeChecked();
      await surface.screenshot({path: `../../build/widget-controls/${pack}-dark-${width}.png`});
      const tab = page.getByRole('tab', {name: 'Preferences', exact: true});
      await tab.focus();
      await page.keyboard.press('Home');
      await expect(page.getByRole('tab', {name: 'Session', exact: true})).toBeFocused();
      await expect(note).toHaveValue(content);
      await expect(page.getByRole('combobox', {name: 'Language', exact: true})).toHaveValue('zh');
      await surface.screenshot({path: `../../build/widget-controls/${pack}-fields-dark-${width}.png`});
    });
  }
}

// A Host page may style every <button>; tabs must keep their own style's shape instead of a bent underline.
test("tabs keep each style's shape when the Host styles every button", async ({page}) => {
  await page.addStyleTag({content: "button { border-radius: 8px; border-bottom: 3px solid rgb(255, 0, 0); }"});
  const segmentRadius: Record<string, string> = {neutral: "0px", editorial: "7px", minimal: "999px", system: "7px", m3: "0px"};
  for (const [pack, radius] of Object.entries(segmentRadius)) {
    await page.getByRole("combobox", {name: "Style pack"}).selectOption(pack);
    await expect(page.locator(".a2ui-surface")).toHaveAttribute("data-pack", pack);
    const selected = page.locator('.lp-tab[aria-selected="true"]');
    await expect(selected).toHaveCSS("border-radius", radius);
    await expect(selected).toHaveCSS("border-bottom-width", "0px");
    await expect(selected).toHaveCSS("min-height", pack === "neutral" || pack === "m3" ? "48px" : /^4[0-3]px$/);
    await page.locator(".lp-tabs").first().screenshot({path: `../../build/widget-controls/${pack}-tabs-host-buttons.png`});
  }
});
