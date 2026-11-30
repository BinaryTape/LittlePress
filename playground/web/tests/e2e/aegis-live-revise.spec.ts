import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";

// A tiny program compiled by generation/aegis-check (`ui-check.mjs`), as the service would serve it.
const program = (heading: string) => `(function () { "use strict"; function App() {
\treturn /* @__PURE__ */ globalThis.React.createElement("div", { style: { padding: "16px" } }, /* @__PURE__ */ globalThis.React.createElement("h1", { style: { fontSize: "20px" } }, ${JSON.stringify(heading)}));
}

;globalThis.__lpMount(App);
})();
`;
const artifact = (heading: string) => {
  const text = program(heading);
  return { program: text, sha256: createHash("sha256").update(text, "utf8").digest("hex"), host_meta: null };
};

const EVENTS = [
  { type: "ui", job_id: "v1", status: "started", request: "杭州天气卡片" },
  { type: "ui", job_id: "v1", status: "progress", step: "write", ms: 0, output_tokens: 0 },
  { type: "ui", job_id: "v1", status: "progress", step: "check", ms: 9000, output_tokens: 2400 },
  { type: "ui", job_id: "v1", status: "ready", title: "杭州天气", version: 1, output_tokens: 2400, timing: [{ step: "ready", ms: 10200 }] },
  { type: "ui", job_id: "v2", status: "started", request: "加上 6 小时折线", base: "v1", version: 2, title: "杭州天气" },
  { type: "ui", job_id: "v2", status: "progress", step: "revise", ms: 0, output_tokens: 0 },
  { type: "ui", job_id: "v2", status: "progress", step: "check", ms: 11000, output_tokens: 3100 },
  { type: "ui", job_id: "v2", status: "progress", step: "fix", ms: 11800, output_tokens: 3100 },
  { type: "ui", job_id: "v2", status: "progress", step: "check", ms: 15400, output_tokens: 3800 },
  {
    type: "ui", job_id: "v2", status: "ready", title: "杭州天气", version: 2, base: "v1", output_tokens: 3800,
    changes: ["加了未来 6 小时温度折线", "右上角加了 °C / °F 切换"], timing: [{ step: "ready", ms: 16300 }],
  },
];

test("a changed program shows its steps, what changed and its version", async ({ page }) => {
  // Anything else the page asks for (models, keys) is simply not there.
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "not found" } }));
  await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "通用" }] } }));
  await page.route("**/api/aegis/live/session", (route) => route.fulfill({ json: { session: "s1", profile: "general", local: false, web: false, search: false } }));
  await page.route("**/api/aegis/live/session/knowledge*", (route) => route.fulfill({ json: { text: "" } }));
  await page.route("**/api/aegis/live/artifacts/*", (route) => {
    const job = new URL(route.request().url()).pathname.split("/").pop() ?? "";
    return route.fulfill({ json: artifact(`Hangzhou weather ${job}`) });
  });
  await page.route("**/api/aegis/live/events*", (route) => route.fulfill({
    status: 200,
    contentType: "text/event-stream",
    headers: { "Cache-Control": "no-cache" },
    // One delivery: the browser waits an hour before it would connect again.
    body: `retry: 3600000\n\n${EVENTS.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}`,
  }));

  await page.goto("/playground/aegis");
  const log = page.getByRole("log", { name: "What was said" });

  // Named by the program's own title once it is ready.
  const first = log.getByRole("group", { name: "New interface: 杭州天气" });
  await expect(first.getByRole("listitem")).toHaveText([/Writing the program\s*9s/, /Checking it in the sandbox\s*1s/]);
  await expect(first).toContainText("Done in 10s · 2.4k tokens");

  const second = log.getByRole("group", { name: "Changing “杭州天气” to v2" });
  await expect(second.getByRole("listitem")).toHaveText([
    /Changing the program\s*11s/, /Checking it in the sandbox\s*1s/, /Fixing what the check found\s*4s/, /Checking it in the sandbox\s*1s/,
    "加了未来 6 小时温度折线", "右上角加了 °C / °F 切换",
  ]);
  await expect(second).toContainText("Updated to v2:");
  await expect(second).toContainText("Done in 16s · 3.8k tokens");

  // The new version takes the place of the old one on the stage.
  await expect(page.getByRole("heading", { name: "杭州天气", level: 2 })).toBeVisible();
  await expect(page.getByText("v2", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.frameLocator("iframe").first().getByText("Hangzhou weather v2")).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: test.info().outputPath("aegis-live-revise.png") });
});

test("a build whose result can no longer arrive stops saying it is running", async ({ page }) => {
  test.setTimeout(60_000);
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "not found" } }));
  await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "General" }] } }));
  await page.route("**/api/aegis/live/session", (route) => route.fulfill({ json: { session: "s1", profile: "general", local: false, web: false, search: false } }));
  await page.route("**/api/aegis/live/session/knowledge*", (route) => route.fulfill({ json: { text: "" } }));
  let streams = 0;
  await page.route("**/api/aegis/live/events*", (route) => {
    // The first stream starts a build and ends; every later one fails, as when the service is gone.
    if (++streams > 1) return route.fulfill({ status: 500, body: "gone" });
    const events = [
      { type: "ui", job_id: "j1", status: "started", request: "A pendulum" },
      { type: "ui", job_id: "j1", status: "progress", step: "write", ms: 0, output_tokens: 0 },
    ];
    return route.fulfill({ status: 200, contentType: "text/event-stream", body: `retry: 100\n\n${events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("")}` });
  });

  await page.goto("/playground/aegis");
  const card = page.getByRole("log", { name: "What was said" }).getByRole("group", { name: "New interface: A pendulum" });
  await expect(card).toContainText("Running");
  await expect(card).toContainText("Not built: no result arrived before the connection was lost", { timeout: 40_000 });
  await expect(card).not.toContainText("Running");
});
