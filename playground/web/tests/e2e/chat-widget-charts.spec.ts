/**
 * The two multi-series chart presets, opened from the normal Playground entry.
 *
 * These presets are baked by the offline engine, so the page needs no service: the
 * local API is answered with 503 the way a cold start finds it, and everything shown
 * comes from the published catalog.json. Screenshots land in build/charts-slice4/shots.
 */
import { readFile, mkdir } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { chooseOption } from "./menuSelect";

const CATALOG_PATH = new URL("../../public/presets/chat-widget/catalog.json", import.meta.url);
const SHOTS = "../../build/charts-slice4/shots";
const PACKS = [
  ["editorial", "Editorial"],
  ["minimal", "Minimal"],
  ["system", "System"],
  ["m3", "Tonal"],
] as const;

let catalogText: string;

test.beforeAll(async () => {
  catalogText = await readFile(CATALOG_PATH, "utf8");
  await mkdir(new URL("../../../../build/charts-slice4/shots", import.meta.url), { recursive: true });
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

async function expectNoHorizontalOverflow(page: Page) {
  // The chart sits in the preview's shadow root; a locator reaches it and fails if it is missing.
  const chart = await page.locator(".chat-widget-host .lp-series-chart").first().evaluate((element) => ({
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
async function tableText(page: Page) {
  return (await page.locator(".lp-series-chart .a2ui-visually-hidden table").innerText()).replace(/\s+/g, " ");
}

const PRESETS = [
  {
    title: "Channel comparison",
    scenario: "campaign-channel-compare",
    chart: ".lp-series-chart-bar",
    legend: ["This week (sessions)", "Last week (sessions)"],
    rowLabels: ["Paid search", "Organic", "Social", "Referral", "Email"],
    // Chart values are printed grouped in threes, the way a report writes numbers.
    values: [
      ["4,820", "4,110"],
      ["3,960", "3,840"],
      ["2,570", "1,980"],
      ["1,240", "1,710"],
      ["980", "940"],
    ],
  },
  {
    title: "Contact channel trend",
    scenario: "support-channel-trend",
    chart: ".lp-series-chart-line",
    legend: ["Chat (contacts)", "Email (contacts)", "Phone (contacts)"],
    rowLabels: ["W33", "W34", "W35", "W36", "W37", "W38"],
    values: [
      ["610", "880", "240"],
      ["690", "820", "236"],
      ["742", "770", "251"],
      ["806", "701", "244"],
      ["863", "648", "238"],
      ["902", "596", "247"],
    ],
  },
] as const;

for (const preset of PRESETS) {
  test(`${preset.title} draws a named multi-series chart and keeps every value readable`, async ({ page }) => {
    await useCatalog(page);
    await openPreset(page, preset.title);

    const chart = page.locator(preset.chart);
    await expect(chart).toBeVisible();

    // Colour is never the only carrier: the legend spells out each series with its unit.
    const legend = chart.locator(".lp-series-legend .lp-series-key");
    await expect(legend).toHaveCount(preset.legend.length);
    for (const [index, name] of preset.legend.entries()) {
      await expect(legend.nth(index)).toHaveText(name);
    }

    // The hidden table must carry every value of the tool result, row by row and series by series.
    const text = await tableText(page);
    for (const name of preset.legend) expect(text).toContain(name);
    for (const [index, label] of preset.rowLabels.entries()) {
      expect(text).toContain([label, ...preset.values[index]].join(" "));
    }

    await expectNoHorizontalOverflow(page);
    await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-neutral-light-wide.png` });

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator(".a2ui-surface")).toHaveAttribute("data-mode", "dark");
    await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-neutral-dark-wide.png` });

    await page.setViewportSize({ width: 390, height: 900 });
    await expectNoHorizontalOverflow(page);
    await expect(chart.locator(".lp-series-legend .lp-series-key")).toHaveCount(preset.legend.length);
    await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-neutral-dark-390.png` });

    await page.emulateMedia({ colorScheme: "light" });
    await expectNoHorizontalOverflow(page);
    expect(await tableText(page)).toBe(text);
    await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-neutral-light-390.png` });
  });

  test(`${preset.title} keeps its legend and values in every style pack`, async ({ page }) => {
    await useCatalog(page);
    await openPreset(page, preset.title);
    await page.getByRole("button", { name: "Options", exact: true }).click();
    for (const [pack, label] of PACKS) {
      await chooseOption(page, page.getByRole("combobox", { name: "Web theme" }), label);
      await expect(page.locator(".a2ui-surface")).toHaveAttribute("data-pack", pack);

      const chart = page.locator(preset.chart);
      await expect(chart.locator(".lp-series-legend .lp-series-key").first()).toHaveText(preset.legend[0]);
      expect(await tableText(page)).toContain(preset.rowLabels[0]);
      await expectNoHorizontalOverflow(page);
      await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-${pack}-light-wide.png` });
    }
  });
}

test("Channel comparison prints each value level with its own bar", async ({ page }) => {
  await useCatalog(page);
  await openPreset(page, "Channel comparison");
  const rows = page.locator(".chat-widget-host .lp-series-chart-bar .lp-series-row");
  await expect(rows).toHaveCount(5);
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    // The bars of one row are 15px apart, so a value a few pixels low reads as the next bar's.
    // The text is measured, not its element: that box is as tall as the bar even when the text hangs below it.
    const offsets = await rows.evaluateAll((elements) => elements.flatMap((row) => {
      const bars = [...row.querySelectorAll(".lp-signal-track")];
      return [...row.querySelectorAll(".lp-series-values b")].map((value, index) => {
        const range = document.createRange();
        range.selectNodeContents(value);
        const text = range.getBoundingClientRect();
        const bar = bars[index].getBoundingClientRect();
        return Math.abs((text.top + text.bottom) / 2 - (bar.top + bar.bottom) / 2);
      });
    }));
    expect(offsets, `@${width}`).toHaveLength(10);
    expect(Math.max(...offsets), `@${width}`).toBeLessThanOrEqual(2);
  }
});
