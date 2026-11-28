import { expect, type Page } from "@playwright/test";

/*
 * The Widget and Report pages open on an empty start (playground/web/README.md#workspace-routes). A test
 * that needs a preset on screen opens it the way a reader does: the Widget from the rail (on a
 * narrow window the rail is in the workspace menu), the Report from its preset link.
 */

/** A stable Report scenario id, used when tests need a saved report. */
export const firstReportPreset = "marketing-profit-conflict";

/** The Report page with a preset open; `query` adds parameters such as `lang=zh-Hans`. */
export function reportPresetPath(id = firstReportPreset, query = "") {
  return `/playground/flow/report?report=${encodeURIComponent(id)}${query ? `&${query}` : ""}`;
}

/** Opens a Widget preset by its title from the rail; the first preset by default. */
export async function openWidgetPreset(page: Page, title = "Flight status") {
  const rail = page.getByRole("navigation", { name: /^(Natural request presets|自然语言请求预设)$/ });
  const menu = page.getByRole("button", { name: /^(Expand navigation|展开导航)$/ });
  await expect(rail.or(menu).first()).toBeVisible();
  if (!await rail.isVisible()) await menu.click();
  await rail.getByRole("button", { name: title, exact: true }).click();
  // The switcher above the result names the open preset (the narrow menu has closed by now).
  await expect(page.getByRole("navigation", { name: /^(Preset navigation|预设切换)$/ })).toContainText(title);
}
