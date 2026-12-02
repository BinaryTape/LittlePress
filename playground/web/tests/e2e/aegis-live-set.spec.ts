import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";

// A program compiled by generation/aegis-check (`ui-check.mjs --state`) that shows its host input `length_m`.
const PROGRAM = `(function () { "use strict"; function App() {
\tconst { length_m } = useHostState();
\treturn /* @__PURE__ */ globalThis.React.createElement("div", { style: { padding: "16px" } }, /* @__PURE__ */ globalThis.React.createElement("h1", { style: { fontSize: "20px" } }, "Pendulum"), /* @__PURE__ */ globalThis.React.createElement("p", { style: { fontSize: "15px" } }, \`length \${length_m} m\`));
}

;globalThis.__lpMount(App);
})();
`;
const ARTIFACT = {
  program: PROGRAM,
  sha256: createHash("sha256").update(PROGRAM, "utf8").digest("hex"),
  host_meta: {
    inputs: { length_m: { type: "number", nullable: false } }, outputs: {}, actions: {},
    state: { revision: 0, inputs: { length_m: 1 } },
  },
};
const INPUTS = [{ name: "length_m", type: "number", value: 1, min: 0.2, max: 3, description: "摆长" }];

test("a value the agent sets in words reaches the running program", async ({ page }) => {
  const sets: unknown[] = [];
  let releaseSet!: () => void;
  const mounted = new Promise<void>((resolve) => { releaseSet = resolve; });
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "not found" } }));
  await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "General" }] } }));
  await page.route("**/api/aegis/live/session", (route) => route.fulfill({ json: { session: "s1", profile: "general", local: false, web: false, search: false } }));
  await page.route("**/api/aegis/live/session/knowledge*", (route) => route.fulfill({ json: { text: "" } }));
  await page.route("**/api/aegis/live/artifacts/*", (route) => route.fulfill({ json: ARTIFACT }));
  await page.route("**/api/aegis/live/ui-event", (route) => {
    sets.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  let stream = 0;
  await page.route("**/api/aegis/live/events*", async (route) => {
    // First the program; once it runs, the page connects again and hears the value being set.
    const events = ++stream === 1
      ? [{ type: "ui", job_id: "p1", status: "started", request: "单摆" },
        { type: "ui", job_id: "p1", status: "ready", title: "单摆", version: 1, inputs: INPUTS, timing: [{ step: "ready", ms: 1000 }] }]
      : [{ type: "set", job_id: "p1", name: "length_m", value: 2 }];
    if (stream > 1) await mounted;
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: `retry: ${stream === 1 ? 500 : 3600000}\n\n${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}`,
    });
  });

  await page.goto("/playground/aegis");
  const program = page.frameLocator("iframe").first();
  await expect(program.getByText("length 1 m")).toBeVisible({ timeout: 15_000 });
  releaseSet();

  await expect(program.getByText("length 2 m")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => sets).toContainEqual({ session: "s1", job_id: "p1", kind: "set", name: "length_m", data: 2 });
});

for (const [value, shown, note] of [[2, "length 2 m", null], [9, "length 1 m", "length_m was not changed"]] as const) {
  test(`a value sent with its program is ${note ? "refused when out of range" : "set once the program runs"}`, async ({ page }) => {
    await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "not found" } }));
    await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "General" }] } }));
    await page.route("**/api/aegis/live/session", (route) => route.fulfill({ json: { session: "s1", profile: "general", local: false, web: false, search: false } }));
    await page.route("**/api/aegis/live/session/knowledge*", (route) => route.fulfill({ json: { text: "" } }));
    await page.route("**/api/aegis/live/artifacts/*", (route) => route.fulfill({ json: ARTIFACT }));
    await page.route("**/api/aegis/live/ui-event", (route) => route.fulfill({ status: 204 }));
    const events = [
      { type: "ui", job_id: "p1", status: "started", request: "单摆" },
      { type: "ui", job_id: "p1", status: "ready", title: "单摆", version: 1, inputs: INPUTS, timing: [{ step: "ready", ms: 1000 }] },
      // In the same batch: the page has not mounted the program yet.
      { type: "set", job_id: "p1", name: "length_m", value },
    ];
    await page.route("**/api/aegis/live/events*", (route) => route.fulfill({
      status: 200, contentType: "text/event-stream",
      body: `retry: 3600000\n\n${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}`,
    }));

    await page.goto("/playground/aegis");
    await expect(page.frameLocator("iframe").first().getByText(shown)).toBeVisible({ timeout: 15_000 });
    if (note) await expect(page.getByRole("log", { name: "What was said" })).toContainText(note);
  });
}
