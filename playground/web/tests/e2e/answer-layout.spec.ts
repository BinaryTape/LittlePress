/**
 * LP-MDX layouts at a desktop, a phone and a narrow width: a four-column grid with a cell spanning two
 * columns and two rows and one spanning the row, a masonry flow with a full-width item, and rows whose
 * spacers push their ends apart. The surface is an answer compiled from LP-MDX
 * (`fixtures/answer-layout.json`), shown in place of the Flight status preset's card.
 */
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { openWidgetPreset } from "./openPreset";

const CATALOG_PATH = new URL("../../public/presets/chat-widget/catalog.json", import.meta.url);
const FIXTURE_PATH = new URL("./fixtures/answer-layout.json", import.meta.url);

async function showLayoutAnswer(page: Page) {
  const catalog = JSON.parse(await readFile(CATALOG_PATH, "utf8"));
  const { messages } = JSON.parse(await readFile(FIXTURE_PATH, "utf8"));
  const entry = catalog.entries.find((candidate: { title: string }) => candidate.title === "Flight status");
  entry.artifact.messages = messages;
  await page.route("**/presets/chat-widget/catalog.json", (route) =>
    route.fulfill({ status: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(catalog) }),
  );
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page, "Flight status");
  await expect(page.locator(".chat-widget-host")).toHaveAttribute("data-loading", "false");
}

type Box = { x: number; y: number; w: number; h: number; text: string };

/** Sets the surface to `width` and reads where the grid cells, flow items and spaced rows sit. */
async function measure(page: Page, width: number) {
  return page.evaluate((target) => {
    const surface = document.querySelector(".chat-widget-host .lp-preview-host")?.shadowRoot?.querySelector<HTMLElement>(".a2ui-surface");
    if (!surface) throw new Error("no rendered surface");
    surface.style.width = `${target}px`;
    surface.style.maxWidth = `${target}px`;
    const boxes = (selector: string): Box[] => [...surface.querySelectorAll<HTMLElement>(selector)].map((node) => {
      const r = node.getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), text: node.textContent ?? "" };
    });
    const box = surface.getBoundingClientRect();
    return {
      overflow: surface.scrollWidth - surface.clientWidth,
      outside: [...surface.querySelectorAll<HTMLElement>("*")].filter((node) => {
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.right > box.right + 1;
      }).length,
      grid: boxes(".lp-grid > *"),
      flow: boxes(".lp-flow > .lp-flow-item"),
      rows: [...surface.querySelectorAll<HTMLElement>(".lp-stack[data-justify='between']")].map((row) => {
        const r = row.getBoundingClientRect();
        const children = [...row.children].map((child) => child.getBoundingClientRect());
        return { left: Math.round(children[0].left - r.left), right: Math.round(r.right - children.at(-1)!.right) };
      }),
    };
  }, width);
}

const columns = (boxes: Box[]) => new Set(boxes.map((item) => item.x)).size;

test("grid spans, flow columns and spacers follow the width", async ({ page }) => {
  await showLayoutAnswer(page);

  const desktop = await measure(page, 760);
  expect(desktop.overflow).toBeLessThanOrEqual(1);
  expect(desktop.outside).toBe(0);
  const [big, ...small] = desktop.grid;
  // Four tracks: the big cell is two cells and a gap wide and two cells and a gap tall.
  expect(columns(desktop.grid)).toBe(3);
  expect(Math.abs(big.w - (2 * small[0].w + (small[1].x - small[0].x - small[0].w)))).toBeLessThanOrEqual(1);
  expect(Math.abs(big.y + big.h - (small[2].y + small[2].h))).toBeLessThanOrEqual(1);
  expect(Math.abs(desktop.grid.at(-1)!.w - (big.w + 2 * small[0].w + 2 * (small[1].x - small[0].x - small[0].w)))).toBeLessThanOrEqual(2);
  // Three flow columns; items keep their order down each column, and the full-width item sits below them all.
  const flowAbove = desktop.flow.slice(0, 5);
  expect(columns(flowAbove)).toBe(3);
  const full = desktop.flow[5];
  expect(full.w).toBeGreaterThan(flowAbove[0].w * 2);
  expect(Math.min(...desktop.flow.slice(6).map((item) => item.y))).toBeGreaterThan(full.y + full.h);
  expect(Math.max(...flowAbove.map((item) => item.y + item.h))).toBeLessThan(full.y);
  expect(desktop.flow.map((item) => item.text.split(/\s/)[0])).toEqual(
    ["DocumentsPassport,", "PowerType", "ClothesLayers:", "MoneySome", "HealthTravel", "Check", "PhoneeSIM", "SnacksFor"]);
  // A spacer leaves no space at either end of its row.
  for (const row of desktop.rows) expect([row.left, row.right]).toEqual([0, 0]);

  const phone = await measure(page, 390);
  expect(phone.overflow).toBeLessThanOrEqual(1);
  expect(phone.outside).toBe(0);
  // Two tracks: both spanning cells take the whole row, the four small ones pair up.
  expect(columns(phone.grid)).toBe(2);
  expect(phone.grid[0].w).toBe(phone.grid.at(-1)!.w);
  expect(columns(phone.flow.slice(0, 5))).toBe(2);
  for (const row of phone.rows) expect([row.left, row.right]).toEqual([0, 0]);

  const narrow = await measure(page, 320);
  expect(narrow.outside).toBe(0);
  expect(columns(narrow.grid)).toBe(1);
  expect(columns(narrow.flow)).toBe(1);
});
