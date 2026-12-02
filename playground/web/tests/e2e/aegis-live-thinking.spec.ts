import { expect, test } from "@playwright/test";

test("the thinking chosen beside the composer reaches the session and is kept", async ({ page }) => {
  const started: Array<Record<string, unknown>> = [];
  const changed: Array<Record<string, unknown>> = [];
  let sessions = 0;
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "not found" } }));
  await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "General" }] } }));
  await page.route("**/api/aegis/live/session", (route) => {
    started.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ json: { session: `s${++sessions}`, profile: "general", local: false, web: false, search: false } });
  });
  await page.route("**/api/aegis/live/session/knowledge*", (route) => route.fulfill({ json: { text: "" } }));
  await page.route("**/api/aegis/live/session/thinking", (route) => {
    changed.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ json: { thinking: "none" } });
  });
  await page.route("**/api/aegis/live/events*", (route) => route.fulfill({ status: 200, contentType: "text/event-stream", body: "retry: 3600000\n\n: connected\n\n" }));

  await page.goto("/playground/aegis");
  await expect.poll(() => started.length).toBe(1);
  expect(started[0].thinking).toBeNull();  // the endpoint's own setting until one is chosen

  await page.getByRole("combobox", { name: "Thinking" }).click();
  await page.getByRole("option", { name: "Thinking: off" }).click();
  await expect(page.getByRole("combobox", { name: "Thinking" })).toContainText("Thinking: off");
  await expect.poll(() => changed).toEqual([{ session: "s1", thinking: "none" }]);

  // Kept for the next visit, and sent with the new session.
  await page.reload();
  await expect.poll(() => started.length).toBe(2);
  expect(started[1].thinking).toBe("none");
  await expect(page.getByRole("combobox", { name: "Thinking" })).toContainText("Thinking: off");
  await page.screenshot({ path: test.info().outputPath("thinking-chip.png") });
});

test("a choice made while the session starts reaches it, and a refused one is undone", async ({ page }) => {
  const changed: Array<Record<string, unknown>> = [];
  let releaseSession!: () => void;
  const sessionReady = new Promise<void>((resolve) => { releaseSession = resolve; });
  let refuse = false;
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "not found" } }));
  await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "General" }] } }));
  await page.route("**/api/aegis/live/session", async (route) => {
    await sessionReady;  // the conversation is still starting while the choice is made
    await route.fulfill({ json: { session: "s1", profile: "general", local: false, web: false, search: false } });
  });
  await page.route("**/api/aegis/live/session/knowledge*", (route) => route.fulfill({ json: { text: "" } }));
  await page.route("**/api/aegis/live/session/thinking", (route) => {
    changed.push(route.request().postDataJSON() as Record<string, unknown>);
    return refuse ? route.fulfill({ status: 500, json: { detail: "the service is down" } }) : route.fulfill({ json: {} });
  });
  await page.route("**/api/aegis/live/events*", (route) => route.fulfill({ status: 200, contentType: "text/event-stream", body: "retry: 3600000\n\n: connected\n\n" }));

  await page.goto("/playground/aegis");
  const chip = page.getByRole("combobox", { name: "Thinking" });
  await chip.click();
  await page.getByRole("option", { name: "Thinking: off" }).click();
  releaseSession();
  await expect.poll(() => changed).toEqual([{ session: "s1", thinking: "none" }]);

  refuse = true;
  await chip.click();
  await page.getByRole("option", { name: "Thinking: high" }).click();
  await expect(page.getByRole("log", { name: "What was said" })).toContainText("Thinking could not be changed");
  await expect(chip).toContainText("Thinking: off");  // what is really in force
});
