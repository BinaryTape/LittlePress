import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";

// A tiny program compiled by generation/aegis-check (`ui-check.mjs`), as the service would serve it.
const PROGRAM = `(function () { "use strict"; function App() {
\treturn /* @__PURE__ */ globalThis.React.createElement("h1", { style: { fontSize: "20px" } }, "Warehouse twin");
}

;globalThis.__lpMount(App);
})();
`;

type Pin = { id: string; version: string; manifest_sha256: string };

/** The pin the checker would give for the runtime files this page serves. */
async function pinOf(page: Page, version: string): Promise<Pin> {
  const manifest = await (await page.request.get(`/program-assets/aegis-quickjs-ui/${version}/manifest.json`)).body();
  return { id: "aegis-quickjs-ui", version, manifest_sha256: createHash("sha256").update(manifest).digest("hex") };
}

async function openWithProgram(page: Page, runtime: Pin | null) {
  // Anything else the page asks for (models, keys) is simply not there.
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "not found" } }));
  await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "General" }] } }));
  await page.route("**/api/aegis/live/session", (route) => route.fulfill({ json: { session: "s1", profile: "general", local: false, web: false, search: false } }));
  await page.route("**/api/aegis/live/session/knowledge*", (route) => route.fulfill({ json: { text: "" } }));
  await page.route("**/api/aegis/live/artifacts/*", (route) => route.fulfill({
    json: { program: PROGRAM, sha256: createHash("sha256").update(PROGRAM, "utf8").digest("hex"), host_meta: null, runtime },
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

/** Every runtime file the page asks for, by its path under the runtime folder. */
function runtimeRequests(page: Page): string[] {
  const asked: string[] = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname.split("/program-assets/aegis-quickjs-ui/")[1];
    if (path) asked.push(path);
  });
  return asked;
}

test("a program runs on the runtime version it was checked on", async ({ page }) => {
  const pin = await pinOf(page, "2.3.0");
  const asked = runtimeRequests(page);
  await openWithProgram(page, pin);
  await expect(page.frameLocator("iframe").first().getByText("Warehouse twin")).toBeVisible({ timeout: 15_000 });
  expect(asked).toContain("2.3.0/worker.js");
});

test("a program without a pin runs on the default runtime", async ({ page }) => {
  const asked = runtimeRequests(page);
  await openWithProgram(page, null);
  await expect(page.frameLocator("iframe").first().getByText("Warehouse twin")).toBeVisible({ timeout: 15_000 });
  expect(asked).toContain("worker.js");
  expect(asked.filter((path) => path.includes("/"))).toEqual([]);
});

for (const [name, change] of [
  ["other files of that version", { manifest_sha256: "0".repeat(64) }],
  ["a version this page does not have", { version: "9.9.9" }],
] as const) {
  test(`a program checked on ${name} is refused`, async ({ page }) => {
    const pin = { ...(await pinOf(page, "2.3.0")), ...change };
    await openWithProgram(page, pin);
    await expect(page.getByText("The program was checked on other runtime files than this page has.").first()).toBeVisible({ timeout: 15_000 });
    await expect(page.locator("iframe")).toHaveCount(0);
  });
}
