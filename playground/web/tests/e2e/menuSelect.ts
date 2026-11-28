import type { Locator, Page } from "@playwright/test";

/**
 * Picks an entry in one of the Options panel's selects (`src/playground/MenuSelect.tsx`, a Base UI
 * Select): open the field, then click the option. An option's name holds its short name, any tag
 * and, for models, the full ID, so `option` can match any of them.
 */
export async function chooseOption(page: Page, field: Locator, option: string | RegExp) {
  await field.click();
  await page.getByRole("option", { name: option }).click();
}

/** A model option by its full ID, which appears under the short name. */
export const modelOption = (id: string) => new RegExp(id.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"));
