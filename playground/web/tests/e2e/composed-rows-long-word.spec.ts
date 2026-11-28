/**
 * A composed list row keeps every word whole, except a word that is wider than the whole row.
 *
 * The text side of a composed row never gets narrower than its longest word (R2,
 * docs/architecture/renderer-visual-contract.md), so a row wraps before it cuts a word. A 40-character
 * order code or a long German compound is wider than a 320 px card, though, and without a cap that
 * minimum pushed the text column out of the card instead of breaking the word. The card here is
 * the Flight status preset's entry with its surface replaced by two rows: an ordinary one and one
 * with such words.
 */
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { openWidgetPreset } from "./openPreset";

const CATALOG_PATH = new URL("../../public/presets/chat-widget/catalog.json", import.meta.url);
const FIXTURE_PATH = new URL("./fixtures/composed-row-long-word.json", import.meta.url);
const CARD_WIDTH = 320;
const ORDER_CODE = "LPX7Q2M9K4R8T1V6W3Y5Z0A2B4C6D8E1F3G5H7J9";
const COMPOUND = "Rindfleischetikettierungsueberwachung";

async function useLongWordCatalog(page: Page) {
  const catalog = JSON.parse(await readFile(CATALOG_PATH, "utf8"));
  const { messages } = JSON.parse(await readFile(FIXTURE_PATH, "utf8"));
  const entry = catalog.entries.find((candidate: { title: string }) => candidate.title === "Flight status");
  entry.artifact.messages = messages;
  await page.route("**/presets/chat-widget/catalog.json", (route) =>
    route.fulfill({ status: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(catalog) }),
  );
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
  await page.route("https://example.com/**", (route) => route.fulfill({ status: 404, body: "" }));
}

test("a word wider than a 320 px card breaks inside the card; other words stay whole", async ({ page }) => {
  await useLongWordCatalog(page);
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page, "Flight status");
  await expect(page.locator(".chat-widget-host")).toHaveAttribute("data-loading", "false");

  const geometry = await page.evaluate(({ width, code, compound }) => {
    const preview = document.querySelector(".chat-widget-host .lp-preview-host")?.shadowRoot;
    const surface = preview?.querySelector<HTMLElement>(".a2ui-surface");
    if (!surface) throw new Error("no rendered surface");
    surface.style.width = `${width}px`;
    surface.style.maxWidth = `${width}px`;
    const box = surface.getBoundingClientRect();
    const leaf = (text: string) => {
      // Meta rows may be drawn in capitals, so the text is matched without case.
      const found = [...surface.querySelectorAll<HTMLElement>("*")].filter((node) => node.textContent?.trim().toLowerCase() === text.toLowerCase());
      const node = found.at(-1);
      if (!node) throw new Error(`no ${text}`);
      return { lines: Math.round(node.getBoundingClientRect().height / parseFloat(getComputedStyle(node).lineHeight)) };
    };
    return {
      surfaceWidth: Math.round(box.width),
      overflow: surface.scrollWidth - surface.clientWidth,
      outside: [...surface.querySelectorAll<HTMLElement>("*")]
        .filter((node) => node.getBoundingClientRect().width > 0 && node.getBoundingClientRect().right > box.right + 1)
        .map((node) => `${node.className}: ${node.textContent?.slice(0, 24)}`),
      code: leaf(code),
      compound: leaf(compound),
      ordinary: leaf("Kawaramachi"),
    };
  }, { width: CARD_WIDTH, code: ORDER_CODE, compound: COMPOUND });

  expect(geometry.surfaceWidth).toBe(CARD_WIDTH);
  // Nothing sticks out of the card, and the card does not scroll sideways.
  expect(geometry.outside).toEqual([]);
  expect(geometry.overflow).toBeLessThanOrEqual(1);
  // The words wider than the row were broken onto more than one line...
  expect(geometry.code.lines).toBeGreaterThanOrEqual(2);
  expect(geometry.compound.lines).toBeGreaterThanOrEqual(2);
  // ...while an ordinary word stays on one line.
  expect(geometry.ordinary.lines).toBe(1);
});
