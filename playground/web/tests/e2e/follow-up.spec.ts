import { readFileSync } from "node:fs";
import { expect, test, type Page, type Route } from "@playwright/test";

// Next steps the reader picks at the end of a card (decided 2026-10-27). The Host gives the options
// and handles the pick; here the Playground is that Host. The two cards were compiled by the real
// widget compiler from data holding `follow_ups` and the Playground's `followup.choose` action.
type Doc = Record<string, any>;
const cards = JSON.parse(readFileSync(new URL("./fixtures/follow-up-artifacts.json", import.meta.url), "utf8"));
const question = "Which stays in Kyoto are worth comparing?";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

function stream(body: Doc, card: Doc | null, material: "model_knowledge" | "sample_data" = "sample_data") {
  const runId = card?.run_id ?? "run_followup_failed";
  const shell = { contract_version: body.contract_version, request_id: body.request_id, run_id: runId };
  const events: Doc[] = [
    { ...shell, event: "started", sequence: 0, stage: "authoring" },
    { ...shell, event: "progress", sequence: 1, stage: material, detail: "Material from the model." },
    card
      ? { ...shell, event: "completed", sequence: 2, stage: "complete", artifact: { ...card, request_id: body.request_id } }
      : { ...shell, event: "failed", sequence: 2, stage: "failed", error: { code: "provider_error", message: "The model did not answer." } },
  ];
  return events.map((event) => `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

async function fulfill(route: Route, card: Doc | null, material?: "model_knowledge" | "sample_data") {
  await route.fulfill({
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "text/event-stream" },
    body: stream(route.request().postDataJSON(), card, material),
  });
}

async function ask(page: Page) {
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("textbox", { name: "Ask LittlePress", exact: true }).fill(question);
  await page.getByRole("button", { name: "Run", exact: true }).click();
}

const surface = (page: Page) => page.locator(".chat-widget-host .a2ui-surface");

test.beforeEach(async ({ page }) => {
  await page.route("**/api/service/models", (route) => route.fulfill({
    json: { engine: "live", models: [{ id: "test/widget-default", provider: "test", model: "widget-default" }], defaults: { widget: "test/widget-default", report: "test/widget-default" } },
  }));
});

test("a question sent alone asks for next steps; a pick runs as the next question with the earlier turns", async ({ page }) => {
  const bodies: Doc[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    bodies.push(route.request().postDataJSON());
    if (bodies.length === 1) return fulfill(route, cards.first, "sample_data");
    await held;
    return fulfill(route, cards.second, "model_knowledge");
  });
  await ask(page);
  await expect(surface(page)).toContainText("Four stays worth comparing");
  // The Playground, as the Host, declared the next-step action on the question sent alone.
  const declared = bodies[0].actions.allowed.find((action: Doc) => action.name === "followup.choose");
  expect(declared).toMatchObject({ risk: "low", invokes_model: true, payload_bindings: { id: { source: "item", path: "/id" }, label: { source: "item", path: "/label" } } });

  await surface(page).getByRole("button", { name: "The cheapest one" }).click();
  await expect.poll(() => bodies.length).toBe(2);
  // While the next card is on its way, the card it was picked from stays.
  await expect(surface(page)).toContainText("Four stays worth comparing");
  await expect(surface(page).getByRole("button", { name: "Near the station" })).toBeVisible();
  const next = bodies[1];
  expect(next.question).toBe("The cheapest one");
  expect(next.answer ?? null).toBeNull();
  expect(next.data ?? null).toBeNull();
  expect(next.instructions).toContain(`- The user asked: ${question}`);
  expect(next.instructions).toContain("- Then the user picked: The cheapest one");
  // The first card's data was sample data: it stays marked as made up for the next answer.
  expect(next.instructions).toContain("illustrative sample data. It is made up, not real");
  expect(next.instructions).toContain("Four stays fit your dates.");
  expect(next.actions.allowed.map((action: Doc) => action.name)).toContain("followup.choose");

  release();
  await expect(surface(page)).toContainText("The cheapest stay");
  await expect(page.locator(".chat-user-turn")).toContainText("The cheapest one");
  await expect(page.locator(".chat-follow-up-context")).toHaveText(`Following on from: ${question}`);

  // A second pick carries both earlier picks, not the first question twice.
  await surface(page).getByRole("button", { name: "For two people" }).click();
  await expect.poll(() => bodies.length).toBe(3);
  expect(bodies[2].question).toBe("For two people");
  expect(bodies[2].instructions.match(/The user asked/g)).toHaveLength(1);
  expect(bodies[2].instructions).toContain("- Then the user picked: The cheapest one\n- Then the user picked: For two people");
});

test("a pick that fails keeps the card it was picked from, so the reader can pick again", async ({ page }) => {
  const bodies: Doc[] = [];
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    bodies.push(route.request().postDataJSON());
    return fulfill(route, bodies.length === 1 ? cards.first : bodies.length === 2 ? null : cards.second);
  });
  await ask(page);
  await surface(page).getByRole("button", { name: "Near the station" }).click();
  await expect.poll(() => bodies.length).toBe(2);
  await expect(page.getByRole("alert").first()).toBeVisible();
  await expect(surface(page)).toContainText("Four stays worth comparing");
  await expect(page.locator(".chat-follow-up-context")).toHaveCount(0);
  // Picking again sends a new request.
  await surface(page).getByRole("button", { name: "The cheapest one" }).click();
  await expect.poll(() => bodies.length).toBe(3);
  await expect(surface(page)).toContainText("The cheapest stay");
});

test("a request with material of its own does not ask for next steps", async ({ page }) => {
  const bodies: Doc[] = [];
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    bodies.push(route.request().postDataJSON());
    return fulfill(route, cards.first);
  });
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("textbox", { name: "Ask LittlePress", exact: true }).fill(question);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("tab", { name: "Materials", exact: true }).click();
  await page.getByRole("textbox", { name: "Answer · optional", exact: true }).fill("Four stays fit your dates.");
  await page.getByRole("button", { name: "Close options", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0].actions.allowed.map((action: Doc) => action.name)).not.toContain("followup.choose");
});

test("Run on a card that came from a pick runs that pick again with its earlier turns; an edited box is a new question", async ({ page }) => {
  const bodies: Doc[] = [];
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    bodies.push(route.request().postDataJSON());
    return fulfill(route, bodies.length === 1 ? cards.first : cards.second);
  });
  await ask(page);
  await surface(page).getByRole("button", { name: "The cheapest one" }).click();
  await expect(page.locator(".chat-follow-up-context")).toBeVisible();
  const box = page.getByRole("textbox", { name: "Ask LittlePress", exact: true });
  await expect(box).toHaveValue("The cheapest one");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(3);
  expect(bodies[2].question).toBe("The cheapest one");
  expect(bodies[2].instructions).toBe(bodies[1].instructions);
  await expect(page.locator(".chat-follow-up-context")).toHaveText(`Following on from: ${question}`);
  // Editing the box starts over: a new question without the earlier turns.
  await box.fill("Something else entirely");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => bodies.length).toBe(4);
  expect(bodies[3].question).toBe("Something else entirely");
  expect(bodies[3].instructions ?? null).toBeNull();
  await expect(page.locator(".chat-follow-up-context")).toHaveCount(0);
});
