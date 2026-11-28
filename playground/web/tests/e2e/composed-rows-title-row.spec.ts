/**
 * R8: in a composed row, a stat beside the item's title is one line at the title's size.
 *
 * The hotel photo preset writes each stay's first line as "name ...... price". The price used to be
 * a large number with its label underneath, so on a wide card that line was two lines tall and a gap
 * opened between the name and the area/rating line, and on a phone the price became a two-line block
 * between them. docs/architecture/renderer-visual-contract.md describes the rule; this checks it in a
 * browser on the published preset, at a desktop card and at a phone width.
 */
import { expect, test, type Page } from "@playwright/test";
import { openWidgetPreset } from "./openPreset";

const PRESET = "Compare stays with photos";

async function firstRow(page: Page) {
  return page.evaluate(() => {
    const preview = document.querySelector(".chat-widget-host .lp-preview-host")?.shadowRoot;
    const head = preview?.querySelector<HTMLElement>('.lp-stack[data-title-row="true"]');
    if (!head) throw new Error("no title row");
    const title = head.querySelector<HTMLElement>(":scope > :is(.lp-heading, .lp-title)")!;
    const stat = head.querySelector<HTMLElement>(":scope > .lp-stat")!;
    const details = head.nextElementSibling as HTMLElement;
    const box = (node: HTMLElement) => node.getBoundingClientRect();
    return {
      line: parseFloat(getComputedStyle(title).lineHeight),
      title: box(title).toJSON(),
      stat: box(stat).toJSON(),
      head: box(head).toJSON(),
      details: box(details).toJSON(),
      value: getComputedStyle(stat.querySelector("strong")!).fontSize,
      heading: getComputedStyle(title).fontSize,
      spoken: stat.getAttribute("aria-label"),
    };
  });
}

test.beforeEach(async ({ page }) => {
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
});

test("a wide card keeps the name and its price on one line with the details right under them", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page, PRESET);
  await expect(page.locator(".chat-widget-host")).toHaveAttribute("data-loading", "false");
  const row = await firstRow(page);
  // The price is drawn at the title's size, on one line beside the name.
  expect(row.value).toBe(row.heading);
  expect(row.stat.height).toBeLessThan(row.line * 1.6);
  expect(row.stat.left).toBeGreaterThanOrEqual(row.title.right);
  // So the title row is one line tall and the details follow it without a gap.
  expect(row.head.height).toBeLessThan(row.line * 1.6);
  expect(row.details.top - row.title.bottom).toBeLessThan(row.line);
  expect(row.spoken).toBe("Nightly 148 USD");
});

test("on a phone the price is one short line under the name", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page, PRESET);
  await expect(page.locator(".chat-widget-host")).toHaveAttribute("data-loading", "false");
  await page.setViewportSize({ width: 390, height: 900 });
  await page.waitForTimeout(300);
  const row = await firstRow(page);
  expect(row.stat.height).toBeLessThan(row.line * 1.6);
  expect(row.stat.top).toBeGreaterThanOrEqual(row.title.bottom - 1);
  expect(row.details.top).toBeGreaterThanOrEqual(row.stat.bottom - 1);
});
