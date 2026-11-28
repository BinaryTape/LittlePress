import { expect, test, type Page } from "@playwright/test";

const picker = (page: Page, name = "Choose page") => page.getByRole("combobox", { name });

async function choosePage(page: Page, label: string) {
  await picker(page).click();
  await page.getByRole("option", { name: label, exact: true }).click();
}

test("the picker lists four pages at one level and history restores the selection", async ({ page }) => {
  await page.goto("/playground/flow/chat-widget");
  await expect(picker(page)).toHaveText("Widget");
  await picker(page).click();
  // Only the picker's own list: the model selector on the same page has options too.
  await expect(page.getByRole("listbox").getByRole("option")).toHaveText(["Widget", "LP-MDX", "Report", "Aegis"]);
  await expect(page.getByRole("listbox").getByRole("group")).toHaveCount(0);
  await page.screenshot({ path: "../../build/playground-navigation/picker-open-1440.png" });
  await page.getByRole("option", { name: "Aegis", exact: true }).click();
  await expect(page).toHaveURL(/\/playground\/aegis$/);
  await expect(picker(page)).toHaveText("Aegis");

  await choosePage(page, "LP-MDX");
  await expect(page).toHaveURL(/\/playground\/flow\/chat-answer$/);
  await expect(picker(page)).toHaveText("LP-MDX");

  await page.goBack();
  await expect(page).toHaveURL(/\/playground\/aegis$/);
  await expect(picker(page)).toHaveText("Aegis");
  await page.goBack();
  await expect(page).toHaveURL(/\/playground\/flow\/chat-widget$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/playground\/aegis$/);
  await page.reload();
  await expect(picker(page)).toHaveText("Aegis");

  await choosePage(page, "Report");
  await expect(page).toHaveURL(/\/playground\/flow\/report$/);
  // The Report page opens on its empty start; no preset is opened for the reader.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("What should the report answer?");
});

test("Aegis retains the Pelican example in a scripts-only sandbox", async ({ page }) => {
  // Open on the example itself: choosing it again below then leaves the page, and focus, in place.
  await page.goto("/playground/aegis?example=pelican");
  await page.getByRole("button", { name: "Pelican Rider", exact: true }).click();
  const frame = page.locator("iframe[title='Pelican Rider, a sandboxed Aegis program']");
  await expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  // The page says above the example that it is a fixed example and calls no model.
  const note = page.getByText("Interactive example · No model call", { exact: true });
  expect((await note.boundingBox())!.y).toBeLessThan((await frame.boundingBox())!.y);
  // Space on the page starts the ride without clicking into the game first; the arrow key does not.
  const game = page.frameLocator("iframe").locator("canvas");
  await expect(game).toHaveAttribute("data-state", "ready");
  // A missed first measurement or resize must not leave the game blank: it re-measures itself.
  const pelican = page.frames().find(item => item !== page.mainFrame())!;
  // As a script in the game's own global scope, so it reaches the game's top-level `let` bindings.
  await pelican.evaluate("W = 0; H = 0; document.getElementById('game').width = 0;");
  await expect.poll(() => pelican.evaluate(() => (document.getElementById("game") as HTMLCanvasElement).width)).toBeGreaterThan(0);
  // Choosing the example leaves focus on its button; Space there keeps its normal meaning.
  await page.keyboard.press("Space");
  await expect(game).toHaveAttribute("data-state", "ready");
  await note.click();
  await page.keyboard.press("ArrowUp");
  await expect(game).toHaveAttribute("data-state", "ready");
  await page.keyboard.press("Space");
  await expect(game).toHaveAttribute("data-state", "running");
  // The game draws and answers a tap: the distance starts counting.
  const canvas = page.frameLocator("iframe").locator("canvas");
  await expect(canvas).toBeVisible();
  await canvas.click();
  await page.waitForTimeout(800);
  await page.screenshot({ path: "../../build/pr165/aegis-migration/pelican-1440.png" });
  await page.getByRole("button", { name: "City walk", exact: true }).click();
  await expect(frame).toHaveCount(0);
  await page.getByText("A note for the day", { exact: true }).first().click();
  const noteField = page.getByRole("textbox", { name: "A note for the day" });
  await noteField.fill("Bring");
  await noteField.press("End");
  await noteField.press("Space");
  await noteField.pressSequentially("a book");
  await expect(noteField).toHaveValue("Bring a book");
});

test("unknown Playground addresses land on Widget", async ({ page }) => {
  await page.goto("/playground/flow/not-a-page");
  await expect(page).toHaveURL(/\/playground\/flow\/chat-widget$/);
  await expect(picker(page)).toHaveText("Widget");

  await page.goto("/playground");
  await expect(page).toHaveURL(/\/playground\/flow\/chat-widget$/);
  await expect(page.getByRole("textbox", { name: "Ask LittlePress" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Playground sections" })).not.toContainText("Generate");
});

test("Playground sidebar reflows without horizontal page overflow", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/playground/flow/report");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("What should the report answer?");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "../../build/playground-navigation/report-390.png", fullPage: true });
  // The page picker is in the workspace menu on a narrow window.
  await page.getByRole("button", { name: "Expand navigation" }).click();
  await picker(page).focus();
  await expect(picker(page)).toBeFocused();
});

test("the picker follows the shared interface language", async ({ page }) => {
  await page.goto("/playground/flow/chat-widget");
  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await page.keyboard.press("Escape");
  const navigation = page.getByRole("navigation", { name: "Playground 分类" });
  await expect(navigation.getByRole("combobox", { name: "选择页面" })).toHaveText("Widget");
});
