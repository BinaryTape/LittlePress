import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { openWidgetPreset } from "./openPreset";

const CATALOG_PATH = new URL("../../public/presets/chat-widget/catalog.json", import.meta.url);
const FIXTURE_PATH = new URL("../../../../ui-foundation/surface/contracts/fixtures/renderer/writing-block.json", import.meta.url);

async function showWritingBlock(page: Page, answerState: "done" | "streaming") {
  const fixture = JSON.parse(await readFile(FIXTURE_PATH, "utf8"));
  const catalog = JSON.parse(await readFile(CATALOG_PATH, "utf8"));
  const entry = catalog.entries.find((candidate: { title: string }) => candidate.title === "Flight status");
  const surface = fixture.surface;
  surface.messages[0].createSurface.dataModel.runtimeState.answerState = answerState;
  entry.artifact = surface;
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          document.documentElement.dataset.writingCopy = text;
        },
      },
    });
  });
  await page.route("**/presets/chat-widget/catalog.json", (route) =>
    route.fulfill({ json: catalog }));
  await page.route("**/api/**", (route) => route.fulfill({ status: 503, body: "Unavailable" }));
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page, "Flight status");

  const surfaceHost = page.locator(".chat-widget-host");
  await expect(surfaceHost).toHaveAttribute("data-loading", "false");
  return { surfaceHost, expected: fixture.copyText as string };
}

test("writing block renders a draft and copies the shared UTF-8 text", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { surfaceHost, expected } = await showWritingBlock(page, "done");
  await expect(surfaceHost.getByText("差旅安排 ✈️", { exact: true })).toBeVisible();
  await expect(surfaceHost.getByText("Draft text", { exact: true })).toHaveCount(0);
  await expect(surfaceHost.getByText('<button copy="not a control">Draft text</button>', { exact: true })).toBeVisible();
  const copy = surfaceHost.getByRole("button", { name: "Copy", exact: true });
  await copy.click();
  const actual = await page.locator("html").getAttribute("data-writing-copy");
  expect(Buffer.from(actual ?? "", "utf8")).toEqual(Buffer.from(expected, "utf8"));
  await surfaceHost.locator(".lp-container-card").screenshot({ path: info.outputPath("writing-block.png") });
});

test("a writing block cannot copy while the answer streams", async ({ page }) => {
  const { surfaceHost } = await showWritingBlock(page, "streaming");
  await expect(surfaceHost.getByRole("button", { name: "Copy", exact: true })).toBeDisabled();
  await expect(page.locator("html")).not.toHaveAttribute("data-writing-copy");
});
