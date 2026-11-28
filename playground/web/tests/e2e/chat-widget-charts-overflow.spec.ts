/**
 * No chart preset may widen the page it is shown in.
 *
 * The hidden data table is the reason this exists: `display: table` treats `width`
 * as a minimum, so the visually-hidden class could not shrink it and it reached
 * 1228px, scrolling 22 of 54 harness pages sideways. A host that happens to clip
 * hides that, which is why the check is on the document and on the chat host, at
 * the narrowest width and a wide one, for every preset that draws a chart.
 *
 * The preset list is read from the published catalog, so a new chart preset is
 * covered the day it is baked. Everything comes from that catalog: the local API is
 * answered with 503, the way a cold start finds it.
 */
import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";

const CATALOG_PATH = new URL("../../public/presets/chat-widget/catalog.json", import.meta.url);
const WIDTHS = [390, 848] as const;

type Component = { component?: string };
type Catalog = {
  entries: {
    scenarioId: string;
    title: string;
    artifact?: { messages: { createSurface?: { components?: Component[] } }[] };
    result?: { a2ui: { messages: { createSurface?: { components?: Component[] } }[] } };
  }[];
};

let catalogText: string;
let chartPresets: { scenarioId: string; title: string }[];

test.beforeAll(async () => {
  catalogText = await readFile(CATALOG_PATH, "utf8");
  const catalog = JSON.parse(catalogText) as Catalog;
  chartPresets = catalog.entries
    .filter((entry) =>
      entry.artifact?.messages.some((message) =>
        (message.createSurface?.components ?? []).some((component) =>
          (component.component ?? "").startsWith("InsightChart_"),
        ),
      ),
    )
    .map((entry) => ({ scenarioId: entry.scenarioId, title: entry.title }));
});

async function useCatalog(page: Page) {
  await page.route("**/presets/chat-widget/catalog.json", (route: Route) =>
    route.fulfill({ status: 200, headers: { "Content-Type": "application/json" }, body: catalogText }),
  );
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
}

async function openPreset(page: Page, title: string) {
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: title, exact: true }).click();
  // Each entry carries the model that baked it, so the card is waited for by what it
  // must contain rather than by which engine produced it.
  await expect(page.locator(".chat-widget-host")).toHaveAttribute("data-loading", "false");
  await expect(page.locator(".chat-widget-host .lp-chart-frame").first()).toBeVisible();
}

/** The document, the chat host and every chart in it, measured against the viewport. */
async function overflow(page: Page) {
  return page.evaluate(() => {
    const host = document.querySelector<HTMLElement>(".chat-widget-host");
    // The card renders inside the preview's shadow root.
    const preview = host?.querySelector(".lp-preview-host")?.shadowRoot;
    if (!preview) throw new Error("no preview shadow root");
    const charts = [...preview.querySelectorAll<HTMLElement>(".lp-chart-frame")];
    return {
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      viewportWidth: document.documentElement.clientWidth,
      hostScrollWidth: host?.scrollWidth ?? 0,
      hostClientWidth: host?.clientWidth ?? 0,
      widest: Math.max(0, ...charts.map((chart) => chart.scrollWidth - chart.clientWidth)),
      chartCount: charts.length,
      // The clipped text alternatives, measured directly. A host that clips hides a
      // box that is too big, so the box itself is what has to be checked.
      hidden: [...preview.querySelectorAll<HTMLElement>(".a2ui-visually-hidden")].map(
        (node) => node.getBoundingClientRect().width,
      ),
    };
  });
}

test("every chart preset stays inside the page and inside the chat host", async ({ page }) => {
  await useCatalog(page);
  expect(chartPresets.length).toBeGreaterThan(0);

  for (const preset of chartPresets) {
    // The preset list is a wide-screen control, so the card is opened first and the
    // page is then narrowed to the width being measured.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openPreset(page, preset.title);

    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      const geometry = await overflow(page);
      const where = `${preset.scenarioId} @${width}`;

      expect(geometry.chartCount, where).toBeGreaterThan(0);
      // A 1px rounding allowance, the same one the other chart specs use.
      expect(geometry.documentWidth, where).toBeLessThanOrEqual(geometry.viewportWidth + 1);
      expect(geometry.bodyWidth, where).toBeLessThanOrEqual(geometry.viewportWidth + 1);
      expect(geometry.hostScrollWidth, where).toBeLessThanOrEqual(geometry.hostClientWidth + 1);
      expect(geometry.widest, where).toBeLessThanOrEqual(1);
      // Every hidden text alternative is clipped to a hairline, whatever its content.
      expect(Math.max(0, ...geometry.hidden), where).toBeLessThanOrEqual(2);
    }
  }
});
