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
  await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "General" }] } }));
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

test("wide screen widens the program beside the conversation, and back", async ({ page }) => {
  await openWithProgram(page);
  await expect(page.frameLocator("iframe").first().getByText("Warehouse twin")).toBeVisible({ timeout: 15_000 });
  const conversation = page.getByRole("region", { name: "Conversation" });
  const program = page.locator("iframe").first();
  const width = async (of: typeof program) => (await of.boundingBox())!.width;
  const even = { conversation: await width(conversation), program: await width(program) };

  const widen = page.getByRole("button", { name: "Wide screen" });
  await expect(widen).toHaveAttribute("aria-pressed", "false");
  await widen.click();

  // 22rem, with the conversation still there to ask for a change.
  await expect.poll(() => width(conversation)).toBeCloseTo(352, 0);
  await expect.poll(() => width(program)).toBeGreaterThan(even.program + 100);
  await expect(page.getByRole("log", { name: "What was said" })).toBeVisible();
  const overflow = await conversation.evaluate((node) => node.scrollWidth - node.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  // The program keeps running: it is resized, not mounted again.
  await expect(page.frameLocator("iframe").first().getByText("Warehouse twin")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("aegis-live-wide.png") });

  await page.getByRole("button", { name: "Side by side" }).click();
  await expect.poll(() => width(conversation)).toBeCloseTo(even.conversation, 0);
});

test("a narrow page offers no wide screen", async ({ page }) => {
  await page.setViewportSize({ width: 600, height: 900 });
  await openWithProgram(page);
  await expect(page.getByRole("heading", { name: "Warehouse twin", level: 2 })).toBeVisible();
  await expect(page.getByRole("button", { name: "Wide screen" })).toHaveCount(0);
});
