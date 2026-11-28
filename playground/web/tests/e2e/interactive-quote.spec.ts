import { expect, test } from "@playwright/test";

// The public renderer receives the server-compiled shared artifact through an ordinary Host.
test.beforeEach(async ({ page }) => {
  await page.route(/\/interactive-quote-host(?:\?.*)?$/, route => route.fulfill({
    contentType: "text/html",
    body: `<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"/><title>报价交互示例</title></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import("/tests/fixtures/interactive-quote-host.tsx");
    </script></body></html>`,
  }));
  await page.goto("/interactive-quote-host");
});

for (const width of [390, 900]) {
  test(`quantity, discount, validation and keyboard recovery at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1100 });
    const surface = page.getByRole("region", { name: "第一份报价" });
    const quantity = surface.getByRole("textbox", { name: "数量", exact: true });
    const discount = surface.getByRole("combobox", { name: "折扣", exact: true });
    await expect(surface.getByRole("group", { name: "总价 CNY 290.00", exact: true })).toBeVisible();
    await surface.screenshot({ path: `../../build/interactive-quote/default-${width}.png` });
    let remoteCalls = 0;
    page.on("request", request => { if (request.method() === "POST") remoteCalls++; });
    await quantity.fill("20");
    await expect(surface.getByRole("group", { name: "总价 CNY 580.00", exact: true })).toBeVisible();
    await quantity.press("Tab");
    await expect(discount).toBeFocused();
    await discount.selectOption("9000");
    await expect(surface.getByRole("group", { name: "总价 CNY 522.00", exact: true })).toBeVisible();
    await expect(surface.getByRole("group", { name: "优惠 CNY 58.00", exact: true })).toBeVisible();
    await expect(surface.getByRole("status")).toContainText("总价: CNY 522.00");
    await surface.screenshot({ path: `../../build/interactive-quote/discount-${width}.png` });
    for (const value of ["", "1.5", "oops", "0", "10000", "20 "]) {
      await quantity.fill(value);
      await expect(quantity).toHaveValue(value);
      await expect(quantity).toHaveAttribute("aria-invalid", "true");
      await expect(surface.locator("[data-calculation-error=true]")).toHaveCount(3);
      expect(await surface.innerText()).not.toContain("CNY 522.00");
    }
    await surface.screenshot({ path: `../../build/interactive-quote/invalid-${width}.png` });
    // Every failed amount keeps its place with a neutral marker, and the reason is written
    // once at the field instead of being repeated on each amount.
    const failed = surface.locator("[data-calculation-error=true]");
    await expect(failed).toHaveCount(3);
    for (const stat of await failed.all()) expect(await stat.innerText()).toContain("—");
    const visible = await surface.innerText();
    expect(visible.split("请输入整数").length - 1, "the integer rule is written once").toBe(1);
    await quantity.fill("20");
    await expect(quantity).toHaveAttribute("aria-invalid", "false");
    await expect(surface.getByRole("group", { name: "总价 CNY 522.00", exact: true })).toBeVisible();
    expect(remoteCalls).toBe(0);
    expect(await surface.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    for (const control of [quantity, discount]) {
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(width <= 600 ? 44 : 24);
      if (width <= 600) expect(await control.evaluate(element => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
    }
  });
}

for (const width of [390, 900]) {
  test(`runtime errors explain recovery once without making valid fields invalid at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/interactive-quote-host?runtime-errors");
    const input = page.getByRole("textbox", { name: "除数", exact: true });
    await expect(page.getByRole("group", { name: "总价 50", exact: true })).toBeVisible();
    await expect(page.getByText("1 min", { exact: true })).toBeVisible();
    await expect(page.getByRole("group", { name: "显式 catalog 150", exact: true })).toBeVisible();
    await input.fill("0");
    await expect(input).toHaveAttribute("aria-invalid", "false");
    await expect(page.getByLabel("Input validity")).toHaveText("true");
    const errors = page.locator('[data-calculation-summary="true"]');
    await expect(errors).toHaveCount(1);
    await expect(errors).toHaveText("除数不能为 0，请修改除数后重新计算。");
    await expect(page.getByRole("status")).toHaveText("除数不能为 0，请修改除数后重新计算。");
    await expect(page.getByRole("status")).not.toContainText("标红");
    await expect(input).toBeFocused();
    await input.fill("2");
    await expect(errors).toHaveCount(0);
    await expect(page.getByRole("group", { name: "总价 50", exact: true })).toBeVisible();
    expect(await page.locator(".a2ui-surface").evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  });
}

test("text calculations use the same compiled language hint as integer field errors", async ({ page }) => {
  await page.goto("/interactive-quote-host?language-errors");
  await page.getByRole("textbox", { name: "除数", exact: true }).fill("0");
  await expect(page.locator(".lp-field-error")).toHaveText("请输入不小于 1 的整数。");
  await expect(page.getByRole("status")).toHaveText("除数：请输入不小于 1 的整数。");
  await expect(page.locator(".a2ui-surface")).not.toContainText("Enter a whole number");
});

test("a valid refresh keeps the draft, focus and caret; old responses and failures preserve current values", async ({ page }) => {
  const surface = page.getByRole("region", { name: "第一份报价" });
  const quantity = surface.getByRole("textbox", { name: "数量", exact: true });
  await quantity.fill("20");
  await surface.getByRole("combobox", { name: "折扣", exact: true }).selectOption("9000");
  await page.getByRole("button", { name: "延迟返回旧单价", exact: true }).click();
  await page.getByRole("button", { name: "更新单价至 30 元", exact: true }).click();
  await quantity.focus();
  await quantity.evaluate(element => (element as HTMLInputElement).setSelectionRange(1,1));
  await expect(surface.getByRole("group", { name: "总价 CNY 540.00", exact: true })).toBeVisible();
  await expect(quantity).toHaveValue("20");
  await expect(quantity).toBeFocused();
  expect(await quantity.evaluate(element => (element as HTMLInputElement).selectionStart)).toBe(1);
  await expect(page.getByLabel("Host 状态")).toHaveText("已忽略旧版本");
  await expect(surface.getByRole("group", { name: "总价 CNY 540.00", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "模拟刷新失败", exact: true }).click();
  await expect(page.getByLabel("Host 状态")).toContainText("价格刷新失败");
  await expect(quantity).toHaveValue("20");
  await expect(surface.getByRole("group", { name: "总价 CNY 540.00", exact: true })).toBeVisible();
});

test("withdrawn choices cannot leave a valid quote, and valid choices recover without clearing quantity", async ({ page }) => {
  const surface = page.getByRole("region", { name: "第一份报价" });
  const quantity = surface.getByRole("textbox", { name: "数量", exact: true });
  const discount = surface.getByRole("combobox", { name: "折扣", exact: true });
  await quantity.fill("20");
  await discount.selectOption("9000");
  await page.getByRole("button", { name: "撤回九折", exact: true }).click();
  await expect(discount).toHaveAttribute("aria-invalid", "true");
  await expect(surface.locator("[data-calculation-error=true]")).toHaveCount(2);
  await expect(surface.getByRole("group", { name: "原价 CNY 580.00", exact: true })).toBeVisible();
  await discount.selectOption("10000");
  await expect(surface.getByRole("group", { name: "总价 CNY 580.00", exact: true })).toBeVisible();
  await expect(quantity).toHaveValue("20");
});

test("separate mounted instances keep their own edits and explicit remount starts a new quote", async ({ page }) => {
  await page.getByRole("button", { name: "显示第二份报价", exact: true }).click();
  const first = page.getByRole("region", { name: "第一份报价" });
  const second = page.getByRole("region", { name: "第二份报价" });
  await first.getByRole("textbox", { name: "数量", exact: true }).fill("20");
  await expect(second.getByRole("textbox", { name: "数量", exact: true })).toHaveValue("10");
  await page.getByRole("button", { name: "开始新报价", exact: true }).click();
  await expect(first.getByRole("textbox", { name: "数量", exact: true })).toHaveValue("10");
  await expect(first.getByRole("group", { name: "总价 CNY 290.00", exact: true })).toBeVisible();
});

test("exact rational terminal values render without losing digits at narrow and wide widths", async ({ page }) => {
  await page.goto("/interactive-quote-host?exact-rational");
  for (const width of [390, 900]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(page.getByRole("group", { name: "Exact decimal 90071992547409.91", exact: true })).toBeVisible();
    await expect(page.getByRole("group", { name: "Exact fraction 1/3", exact: true })).toBeVisible();
    const surface = page.locator(".a2ui-surface");
    expect(await surface.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    await surface.screenshot({ path: `../../build/interactive-quote/exact-rational-${width}.png` });
  }
});

test("a scalar business-data root renders the same calculation accepted by the contract", async ({ page }) => {
  await page.goto("/interactive-quote-host?scalar-root");
  await expect(page.getByRole("group", { name: "Scalar root 6", exact: true })).toBeVisible();
});

test("calculation announcements follow rendered content and the active tab", async ({ page }) => {
  await page.goto("/interactive-quote-host?announcement-visibility");
  await expect(page.getByRole("group", { name: "Hidden total 2", exact: true })).toHaveCount(0);
  await expect(page.getByRole("group", { name: "Inactive total 2", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Update calculated data" }).click();
  await expect(page.getByRole("group", { name: "Shown total 4", exact: true })).toBeVisible();
  const status = page.getByRole("status");
  await expect(status).toContainText("Shown total: 4");
  await expect(status).not.toContainText("Hidden total");
  await expect(status).not.toContainText("Inactive total");
  await page.getByRole("tab", { name: "Details", exact: true }).click();
  await expect(page.getByRole("group", { name: "Inactive total 4", exact: true })).toBeVisible();
  await expect(status).toContainText("Inactive total: 4");
  await page.getByRole("tab", { name: "Overview", exact: true }).click();
  await page.getByRole("button", { name: "Update calculated data" }).click();
  await expect(status).toContainText("Shown total: 6");
  await expect(status).not.toContainText("Inactive total");
  await expect(status).not.toContainText("Hidden total");
});

test("replacement surfaces start with a fresh calculation announcement baseline", async ({ page }) => {
  await page.goto("/interactive-quote-host?announcement-visibility");
  await page.getByRole("button", { name: "Update calculated data" }).click();
  await expect(page.getByRole("status")).toContainText("Shown total: 4");
  await page.getByRole("button", { name: "Replace calculation surface" }).click();
  await expect(page.getByRole("group", { name: "Shown total 20", exact: true })).toBeVisible();
  await page.clock.install();
  await page.clock.runFor(500);
  await expect(page.getByRole("status")).toHaveText("");
});

test("calculation announcements wait for an editing pause and omit unchanged amounts", async ({ page }) => {
  const surface = page.getByRole("region", { name: "第一份报价" });
  const quantity = surface.getByRole("textbox", { name: "数量", exact: true });
  const status = surface.getByRole("status");
  await expect(quantity).toBeVisible();
  await page.clock.install({ time: new Date("2030-01-01T00:00:00Z") });
  await page.clock.pauseAt(new Date("2030-01-01T00:00:01Z"));
  await expect(status).toHaveText("");
  for (const value of ["1", "12", "120"]) {
    await quantity.fill(value);
    await page.clock.runFor(100);
    expect(await status.textContent()).toBe("");
  }
  await page.clock.runFor(299);
  expect(await status.textContent()).toBe("");
  await page.clock.runFor(1);
  await expect(status).toContainText("总价: CNY 3480.00");
  await expect(status).toContainText("原价: CNY 3480.00");
  await expect(status).not.toContainText("单价");
  await expect(status).not.toContainText("优惠");
  await quantity.fill("121");
  await page.clock.runFor(100);
  await quantity.fill("120");
  expect(await status.textContent()).toBe("");
  await page.clock.runFor(399);
  expect(await status.textContent()).toBe("");
  await page.clock.runFor(101);
  expect(await status.textContent()).toBe("");
  await quantity.fill("oops");
  expect(await status.textContent()).toBe("");
  await page.clock.runFor(400);
  // Failed amounts share one phrase, so the region reports the state once.
  await expect(status).toContainText("金额暂不可用");
  expect((await status.textContent())!.match(/金额暂不可用/gu)).toHaveLength(1);
  await expect(status).not.toContainText("CNY 3480.00");
  await expect(status).not.toContainText("请输入整数");
});

test("composition text is preserved until completion, then validated without restoring defaults", async ({ page }) => {
  const surface = page.getByRole("region", { name: "第一份报价" });
  const quantity = surface.getByRole("textbox", { name: "数量", exact: true });
  await quantity.dispatchEvent("compositionstart");
  await quantity.fill("二十");
  await expect(quantity).toHaveValue("二十");
  await quantity.dispatchEvent("compositionend", { data: "二十" });
  await expect(quantity).toHaveValue("二十");
  await expect(quantity).toHaveAttribute("aria-invalid", "true");
  await expect(surface.locator("[data-calculation-error=true]")).toHaveCount(3);
  await quantity.fill("20");
  await expect(surface.getByRole("group", { name: "总价 CNY 580.00", exact: true })).toBeVisible();
});
