/**
 * The radar, scatter and radial presets, opened from the normal Playground entry.
 *
 * These presets are baked by the offline engine, so the page needs no service: the
 * local API is answered with 503 the way a cold start finds it, and everything shown
 * comes from the published catalog.json. Screenshots land in build/charts-slice6/presets.
 */
import { readFile, mkdir } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { chooseOption } from "./menuSelect";

const CATALOG_PATH = new URL("../../public/presets/chat-widget/catalog.json", import.meta.url);
const SHOTS = "../../build/charts-slice6/presets";
const PACKS = [
  ["editorial", "Editorial"],
  ["minimal", "Minimal"],
  ["system", "System"],
  ["m3", "Tonal"],
] as const;

let catalogText: string;

test.beforeAll(async () => {
  catalogText = await readFile(CATALOG_PATH, "utf8");
  await mkdir(new URL("../../../../build/charts-slice6/presets", import.meta.url), { recursive: true });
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
    title: "Vendor fit profile",
    scenario: "vendor-fit-profile",
    chart: ".lp-series-chart-radar",
    legend: ["Northwind (score 0-1)", "Beacon (score 0-1)"],
    axes: ["Uptime", "Support", "Pricing", "Security", "Roadmap"],
    rows: [
      ["Uptime", "0.86", "0.62"],
      ["Support", "0.72", "0.88"],
      ["Pricing", "0.55", "0.74"],
      ["Security", "0.91", "0.58"],
      ["Roadmap", "0.64", "0.79"],
    ],
    points: 0,
    tracks: 0,
    unit: "",
  },
  {
    title: "Effort against impact",
    scenario: "backlog-effort-impact",
    chart: ".lp-scatter-chart",
    legend: [],
    axes: ["Effort", "Impact"],
    rows: [
      ["Bulk export", "2", "8", "14"],
      ["SSO", "5", "9", "22"],
      ["Dark mode", "1", "4", "9"],
      ["Audit log", "8", "7", "11"],
      ["Webhooks", "6", "5", "17"],
      ["Mobile share", "3", "3", "7"],
    ],
    points: 6,
    tracks: 0,
    unit: "",
  },
  {
    title: "Metered cost",
    scenario: "metered-cost-rings",
    chart: ".lp-radial-chart",
    legend: [],
    axes: [],
    rows: [
      ["API calls", "812"],
      ["Storage", "540"],
      ["Seats", "233"],
    ],
    points: 0,
    tracks: 3,
    unit: "USD",
  },
] as const;

for (const preset of PRESETS) {
  test(`${preset.title} keeps every bound value readable and nothing derived`, async ({ page }) => {
    await useCatalog(page);
    await openPreset(page, preset.title);

    const chart = page.locator(preset.chart);
    await expect(chart).toBeVisible();

    // Colour is never the only carrier: a radar names its series in the legend and
    // its axes under the plot, a scatter names its points and axes, and every ring
    // is named with its own value beside it.
    if (preset.legend.length > 0) {
      const legend = chart.locator(".lp-series-legend .lp-series-key");
      await expect(legend).toHaveCount(preset.legend.length);
      for (const [index, name] of preset.legend.entries()) {
        await expect(legend.nth(index)).toHaveText(name);
      }
    }
    for (const axis of preset.axes) {
      await expect(chart).toContainText(axis);
    }
    if (preset.points > 0) {
      // Up to eight points carry their name on the plot; nothing waits for a hover.
      await expect(chart.locator(".lp-scatter-point")).toHaveCount(preset.points);
      await expect(chart.locator(".lp-scatter-name")).toHaveCount(preset.points);
      expect(await chart.locator(".lp-scatter-plot").getAttribute("title")).toBeNull();
    }
    if (preset.tracks > 0) {
      await expect(chart.locator(".lp-radial-arc")).toHaveCount(preset.tracks);
      // A ring is a proportion of the largest value in the set, so the whole set
      // shares one unit: it is written once, in the list header, never per track.
      const unit = chart.locator(".lp-pie-labels > .lp-series-unit");
      await expect(unit).toHaveCount(1);
      await expect(unit).toHaveText(preset.unit);
      const labels = chart.locator(".lp-pie-label");
      await expect(labels).toHaveCount(preset.tracks);
      for (const [index, row] of preset.rows.entries()) {
        // The name is the bound row label and nothing else: no per-track unit.
        await expect(labels.nth(index).locator("span")).toHaveText(row[0]);
        await expect(labels.nth(index).locator("b")).toHaveText(row[1]);
      }
      expect((await chart.locator(".lp-pie-labels").innerText()).split(preset.unit).length - 1).toBe(1);
      // A ring is a proportion the renderer draws, never a number it writes down.
      expect(await chart.locator(".lp-pie-body").innerText()).not.toMatch(/%/);
    }

    // The hidden table must carry the tool result exactly, row by row and series by series.
    const text = await tableText(page, preset.chart);
    for (const row of preset.rows) {
      expect(text).toContain(row.join(" "));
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
      expect(await tableText(page, preset.chart)).toContain(preset.rows[0][0]);
      await expectNoHorizontalOverflow(page, preset.chart);
      await page.locator(".chat-widget-host").screenshot({ path: `${SHOTS}/${preset.scenario}-${pack}-light-wide.png` });
    }
  });
}
