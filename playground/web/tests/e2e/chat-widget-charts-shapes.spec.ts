/**
 * The area and share presets, opened from the normal Playground entry.
 *
 * These presets are baked by the offline engine, so the page needs no service: the
 * local API is answered with 503 the way a cold start finds it, and everything shown
 * comes from the published catalog.json. Screenshots land in build/charts-slice5/presets.
 */
import { readFile, mkdir } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { chooseOption } from "./menuSelect";

const CATALOG_PATH = new URL("../../public/presets/chat-widget/catalog.json", import.meta.url);
const SHOTS = "../../build/charts-slice5/presets";
const PACKS = [
  ["editorial", "Editorial"],
  ["minimal", "Minimal"],
  ["system", "System"],
  ["m3", "Tonal"],
] as const;

let catalogText: string;

test.beforeAll(async () => {
  catalogText = await readFile(CATALOG_PATH, "utf8");
  await mkdir(new URL("../../../../build/charts-slice5/presets", import.meta.url), { recursive: true });
});

/** Serve the published catalog so the page runs on the baked results alone. */
async function useCatalog(page: Page) {
  await page.route("**/presets/chat-widget/catalog.json", async (route: Route) => {
    await route.fulfill({ status: 200, headers: { "Content-Type": "application/json" }, body: catalogText });
  });
  // A cold start with no local service: the page must live on the baked results alone.
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
}

async function openPreset(page: Page, title: string) {
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: title, exact: true }).click();
  await expect(page.locator(".chat-widget-host")).toHaveAttribute("data-model", "widget-recipes-v0");
}

async function expectNoHorizontalOverflow(page: Page, selector: string) {
  // The chart sits in the preview's shadow root; a locator reaches it and fails if it is missing.
  const chart = await page.locator(`.chat-widget-host ${selector}`).first().evaluate((element) => ({
    chartScrollWidth: element.scrollWidth,
    chartClientWidth: element.clientWidth,
  }));
  const geometry = { ...chart, ...await page.evaluate(() => ({
    bodyWidth: document.body.scrollWidth,
    viewportWidth: document.documentElement.clientWidth,
    hostWidth: document.querySelector<HTMLElement>(".chat-widget-host")?.getBoundingClientRect().width ?? 0,
  })) };
  expect(geometry.bodyWidth).toBeLessThanOrEqual(geometry.viewportWidth + 1);
  expect(geometry.hostWidth).toBeLessThanOrEqual(geometry.viewportWidth);
  expect(geometry.chartScrollWidth).toBeLessThanOrEqual(geometry.chartClientWidth + 1);
}

/** Every value in the tool result, read back out of the chart's hidden data table. */
async function tableText(page: Page, selector: string) {
  return (await page.locator(`${selector} .a2ui-visually-hidden table`).innerText()).replace(/\s+/g, " ");
}

const PRESETS = [
  {
    title: "Backlog by severity",
    scenario: "support-backlog-mix",
    chart: ".lp-series-chart-area",
    legend: ["Low (tickets)", "Medium (tickets)", "High (tickets)"],
    rowLabels: ["09-14", "09-15", "09-16", "09-17", "09-18", "09-19", "09-20"],
    values: [
      ["26", "12", "4"],
      ["28", "14", "5"],
      ["31", "13", "4"],
      ["30", "15", "6"],
      ["34", "17", "5"],
      ["33", "16", "4"],
      ["29", "14", "3"],
    ],
  },
  {
    title: "Refund reasons",
    scenario: "refund-reason-mix",
    chart: ".lp-pie-chart",
    legend: [],
    rowLabels: ["Arrived damaged", "Wrong size", "Late delivery", "Changed mind", "Duplicate order"],
    values: [["186"], ["142"], ["97"], ["64"], ["31"]],
  },
] as const;

for (const preset of PRESETS) {
  test(`${preset.title} keeps every bound value readable and nothing derived`, async ({ page }) => {
    await useCatalog(page);
    await openPreset(page, preset.title);

    const chart = page.locator(preset.chart);
    await expect(chart).toBeVisible();

    // Colour is never the only carrier: a series has a legend entry with its unit,
    // and a slice is named with its own value right beside the ring.
    if (preset.legend.length > 0) {
      const legend = chart.locator(".lp-series-legend .lp-series-key");
      await expect(legend).toHaveCount(preset.legend.length);
      for (const [index, name] of preset.legend.entries()) {
        await expect(legend.nth(index)).toHaveText(name);
      }
    } else {
      const labels = chart.locator(".lp-pie-label");
      await expect(labels).toHaveCount(preset.rowLabels.length);
      for (const [index, label] of preset.rowLabels.entries()) {
        await expect(labels.nth(index)).toContainText(label);
        await expect(labels.nth(index)).toContainText(preset.values[index][0]);
      }
      // The renderer shows bound values only: no percentage, no total it computed.
      const drawn = await chart.locator(".lp-pie-body").innerText();
      expect(drawn).not.toMatch(/%/);
      expect(drawn).not.toContain("520");
    }

    // The hidden table must carry the tool result exactly, row by row and series by series.
    const text = await tableText(page, preset.chart);
    for (const [index, label] of preset.rowLabels.entries()) {
      expect(text).toContain([label, ...preset.values[index]].join(" "));
    }

    await expectNoHorizontalOverflow(page, preset.chart);
    await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-neutral-light-wide.png` });

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator(".a2ui-surface")).toHaveAttribute("data-mode", "dark");
    await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-neutral-dark-wide.png` });

    await page.setViewportSize({ width: 390, height: 900 });
    await expectNoHorizontalOverflow(page, preset.chart);
    await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-neutral-dark-390.png` });

    await page.emulateMedia({ colorScheme: "light" });
    await expectNoHorizontalOverflow(page, preset.chart);
    expect(await tableText(page, preset.chart)).toBe(text);
    await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-neutral-light-390.png` });
  });

  test(`${preset.title} keeps its labels and values in every style pack`, async ({ page }) => {
    await useCatalog(page);
    await openPreset(page, preset.title);
    await page.getByRole("button", { name: "Options", exact: true }).click();
    for (const [pack, label] of PACKS) {
      await chooseOption(page, page.getByRole("combobox", { name: "Web theme" }), label);
      await expect(page.locator(".a2ui-surface")).toHaveAttribute("data-pack", pack);

      const chart = page.locator(preset.chart);
      await expect(chart).toBeVisible();
      expect(await tableText(page, preset.chart)).toContain(preset.rowLabels[0]);
      await expectNoHorizontalOverflow(page, preset.chart);
      await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-${pack}-light-wide.png` });
    }
  });
}
