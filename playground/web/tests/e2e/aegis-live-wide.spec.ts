import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";

// A tiny program compiled by generation/aegis-check (`ui-check.mjs`), as the service would serve it.
const PROGRAM = `(function () { "use strict"; function App() {
\treturn /* @__PURE__ */ globalThis.React.createElement("h1", { style: { fontSize: "20px" } }, "Warehouse twin");
}

;globalThis.__lpMount(App);
})();
`;

async function openWithProgram(page: Page) {
  // Anything else the page asks for (models, keys) is simply not there.
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "not found" } }));
  await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "General · explain and build" }] } }));
  await page.route("**/api/aegis/live/session", (route) => route.fulfill({ json: { session: "s1", profile: "general", local: false, web: false, search: false } }));
  await page.route("**/api/aegis/live/session/knowledge*", (route) => route.fulfill({ json: { text: "" } }));
  await page.route("**/api/aegis/live/artifacts/*", (route) => route.fulfill({
    json: { program: PROGRAM, sha256: createHash("sha256").update(PROGRAM, "utf8").digest("hex"), host_meta: null },
  }));
  const events = [
    { type: "ui", job_id: "v1", status: "started", request: "A warehouse twin" },
    { type: "ui", job_id: "v1", status: "ready", title: "Warehouse twin", version: 1, output_tokens: 900, timing: [{ step: "ready", ms: 4000 }] },
  ];
  await page.route("**/api/aegis/live/events*", (route) => route.fulfill({
    status: 200,
    contentType: "text/event-stream",
    // One delivery: the browser waits an hour before it would connect again.
    body: `retry: 3600000\n\n${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}`,
  }));
  await page.goto("/playground/aegis");
}

test("the program gets most of the row beside the conversation", async ({ page }) => {
  await openWithProgram(page);
  await expect(page.frameLocator("iframe").first().getByText("Warehouse twin")).toBeVisible({ timeout: 15_000 });
  const conversation = page.getByRole("region", { name: "Conversation" });
  const width = async (of: typeof conversation) => (await of.boundingBox())!.width;
  const composer = (name: string) => width(page.getByRole("combobox", { name }));
  const share = async () => (await width(page.locator("iframe").first())) / (await width(conversation));
  for (const viewport of [1920, 1440, 1024]) {
    await page.setViewportSize({ width: viewport, height: 1000 });
    await expect.poll(share).toBeGreaterThan(viewport > 1200 ? 1.5 : 1.05);
    expect(await width(conversation)).toBeLessThanOrEqual(416);
    expect(await conversation.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
    // Both choices of the composer keep room for the start of their text.
    await expect.poll(() => composer("Scenario")).toBeGreaterThan(viewport > 1200 ? 80 : 55);
    await expect.poll(() => composer("Thinking")).toBeGreaterThan(viewport > 1200 ? 80 : 55);
    await page.screenshot({ path: test.info().outputPath(`aegis-live-${viewport}.png`) });
  }
  // The Options column takes its room from both, and the program still has the larger part.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole("button", { name: "Options" }).click();
  for (const viewport of [1440, 1210]) {
    await page.setViewportSize({ width: viewport, height: 1000 });
    await expect.poll(share).toBeGreaterThan(1.02);
    expect(await conversation.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(0);
  }
  await page.screenshot({ path: test.info().outputPath("aegis-live-options.png") });
});

test("a narrow page puts the program and the conversation in one column", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 900 });
  await openWithProgram(page);
  await expect(page.getByRole("heading", { name: "Warehouse twin", level: 2 })).toBeVisible();
  const program = (await page.locator("iframe").first().boundingBox())!, conversation = (await page.getByRole("region", { name: "Conversation" }).boundingBox())!;
  expect(program.width).toBeGreaterThan(500);
  expect(conversation.width).toBeGreaterThan(500);
});
