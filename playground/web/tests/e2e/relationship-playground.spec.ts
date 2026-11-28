import { expect, test } from "@playwright/test";

for (const width of [1440, 768, 360]) {
  test(`city walk opens in Aegis and retains Host state at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(`/playground/flow/chat-widget${width === 360 ? "?lang=zh-Hans" : ""}`);
    await page.getByRole("button", { name: /^(Options|选项)$/ }).click();
    await expect(page.getByRole("tab", { name: /^(Materials|材料)$/ })).toBeVisible();
    await page.getByRole("button", { name: /Close options|关闭选项/ }).click();
    if (width <= 900) await page.getByRole("button", { name: /Expand navigation|展开导航/ }).click();
    await expect(page.getByRole("button", { name: /City walk|城市漫游/, exact: true })).toHaveCount(0);
    await page.getByRole("combobox", { name: /Choose page|选择页面/ }).click();
    await page.getByRole("option", { name: "Aegis", exact: true }).click();
    await expect(page).toHaveURL(/\/playground\/aegis$/);
    if (width <= 900) await page.getByRole("button", { name: /Expand navigation|展开导航/ }).click();
    await page.getByRole("button", { name: /City walk|城市漫游/, exact: true }).click();
    await expect(page.getByRole("textbox", { name: /Ask LittlePress|向 LittlePress 提问/ })).toHaveCount(0);
    await expect(page.getByText(/Interactive example · No model call|交互示例 · 未调用模型/)).toBeVisible();
    const guest = page.frameLocator("iframe");
    const plan = guest.getByRole("button", { name: /Explore & plan this stop|查看地点与安排行程/ });
    await expect(plan).toBeVisible();
    await plan.click();
    await page.getByRole("radio", { name: /Afternoon|下午/ }).check();
    await page.getByRole("button", { name: /Add to my day|加入行程/, exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: /1 of 3 stops planned|已安排 1 个地点/ })).toBeVisible();
    await page.getByText(/A note for the day|写给今天的备注/, { exact: true }).first().click();
    const note = page.getByRole("textbox", { name: /A note for the day|写给今天的备注/ });
    await note.fill("Draft kept outside the diagram");
    await page.getByRole("button", { name: /Reload route|重新加载路线/ }).click();
    await expect(plan).toBeVisible();
    await expect(note).toHaveValue("Draft kept outside the diagram");
    await expect(page.getByRole("status").filter({ hasText: /1 of 3 stops planned|已安排 1 个地点/ })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    await page.getByRole("heading", { name: /A day in Kyoto|京都一日漫游/ }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `../../build/pr165/aegis-migration/city-walk-${width}.png`, fullPage: true });
    await page.getByRole("button", { name: /Reset example|重置示例/ }).click();
    await expect(page.getByRole("status").filter({ hasText: /0 of 3 stops planned|已安排 0 个地点/ })).toBeVisible();
    await page.goto("/playground/aegis?example=city-walk");
    await expect(page).toHaveURL(/\/playground\/aegis\?example=city-walk$/);
    await expect(plan).toBeVisible();
    if (width <= 900) {
      await page.getByRole("button", { name: /Expand navigation|展开导航/ }).click();
      await page.getByRole("button", { name: /Pelican Rider|鹈鹕骑车/, exact: true }).click();
      await expect(page.locator("iframe[title='Pelican Rider, a sandboxed Aegis program']")).toBeVisible();
      await page.getByRole("button", { name: /Expand navigation|展开导航/ }).click();
      await page.getByRole("button", { name: /City walk|城市漫游/, exact: true }).click();
      await expect(plan).toBeVisible();
    }
  });
}

test("Aegis follows city-walk links while mounted, including query-only history", async ({ page }) => {
  await page.goto("/playground/aegis?example=pelican");
  const pelican = page.locator("iframe[title='Pelican Rider, a sandboxed Aegis program']");
  const cityWalk = page.getByRole("heading", { name: "A day in Kyoto" });
  await expect(pelican).toBeVisible();
  const navigate = async (path: string) => page.evaluate(async destination => {
    const { navigateWorkspace } = await import("/src/shared/navigation.ts");
    navigateWorkspace(destination);
  }, path);
  await navigate("/playground/aegis?example=city-walk");
  await expect(page).toHaveURL(/\/playground\/aegis\?example=city-walk$/);
  await expect(cityWalk).toBeVisible();
  await navigate("/playground/aegis?example=pelican");
  await expect(pelican).toBeVisible();
  await page.goBack();
  await expect(cityWalk).toBeVisible();
  await page.goForward();
  await expect(pelican).toBeVisible();
  await navigate("/playground/aegis?example=city-walk");
  await page.getByRole("button", { name: "Pelican Rider", exact: true }).click();
  await expect(pelican).toBeVisible();
  await navigate("/playground/aegis?example=city-walk");
  await expect(cityWalk).toBeVisible();
  await page.getByText("A note for the day", { exact: true }).first().click();
  await page.getByRole("textbox", { name: "A note for the day" }).fill("Keep this draft");
  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("textbox", { name: "写给今天的备注" })).toHaveValue("Keep this draft");
});
