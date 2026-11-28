import { readFile, mkdir } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { openWidgetPreset } from "./openPreset";

const catalog = JSON.parse(await readFile(new URL("../../public/presets/chat-widget/catalog.json", import.meta.url), "utf8"));
const shots = "../../build/playground-action-concurrency";

async function openActions(page: Page) {
  const pending = new Map<string, { route: Route; sent: Record<string, unknown> }>();
  const calls: string[] = [];
  await page.route("**/api/service/models", route => route.fulfill({ json: {
    engine: "offline", models: [], defaults: { widget: null, report: null },
  } }));
  await page.route("**/api/service/widget-generations/*/usage", route => route.fulfill({ json: {
    provider: null, model: null, input_tokens: 0, output_tokens: 0, model_calls: 0, estimated_cost_usd: 0,
  } }));
  await page.route("**/api/service/widget-generations/stream", async route => {
    const sent = route.request().postDataJSON();
    const source = structuredClone(catalog.entries[0].artifact);
    const surface = source.messages[0].createSurface;
    const first = surface.components.find((component: { id: string }) => component.id === "button_06");
    const second = structuredClone(first);
    second.id = "gate_map";
    second.label = "Open gate map";
    second.tapAction.event.name = "flight.open_map";
    surface.components.push(second);
    surface.components.find((component: { id: string }) => component.id === "column_01").children.push(second.id);
    const artifact = {
      contract_version: sent.contract_version, request_id: sent.request_id, run_id: "run_concurrent_actions",
      artifact_id: "artifact_concurrent_actions", revision: 0, surface_id: surface.surfaceId,
      protocol: source.protocol, catalog: source.catalog,
      messages: source.messages, source: { id: "littlepress", version: "test" },
    };
    const event = { event: "completed", sequence: 0, stage: "complete", contract_version: sent.contract_version,
      request_id: sent.request_id, run_id: artifact.run_id, artifact };
    await route.fulfill({ contentType: "text/event-stream", body: `event: completed\ndata: ${JSON.stringify(event)}\n\n` });
  });
  await page.route("**/api/service/widget-generations/*/actions", route => {
    const sent = route.request().postDataJSON();
    calls.push(sent.action_name);
    pending.set(sent.action_name, { route, sent });
  });
  await page.goto("/playground/flow/chat-widget?lang=en");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const first = page.getByRole("button", { name: "Open boarding pass", exact: true });
  const second = page.getByRole("button", { name: "Open gate map", exact: true });
  await first.click();
  await expect.poll(() => pending.has("flight.open_pass")).toBe(true);
  await second.click();
  await expect.poll(() => pending.has("flight.open_map")).toBe(true);
  const finish = async (name: string, mode: "success" | "http-error" | "mismatched-receipt" = "success") => {
    const { route, sent } = pending.get(name)!;
    await route.fulfill(mode === "http-error" ? { status: 503, json: { detail: "Earlier action unavailable" } } : {
      json: { status: "simulated", invocation_id: mode === "mismatched-receipt" ? "wrong_invocation" : sent.invocation_id,
        action_name: sent.action_name, result: { accepted: true, simulation: true } },
    });
  };
  return { first, second, finish, calls };
}

for (const width of [390, 1440]) {
  for (const order of ["first-first", "second-first"] as const) {
    test(`independent actions both succeed at ${width}px, ${order}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      const { first, second, finish, calls } = await openActions(page);
      await expect(first).toHaveAttribute("aria-busy", "true");
      await expect(second).toHaveAttribute("aria-busy", "true");
      const names = order === "first-first" ? ["flight.open_pass", "flight.open_map"] : ["flight.open_map", "flight.open_pass"];
      await finish(names[0]);
      await expect(page.locator("[data-action-status=pending]")).toHaveCount(1);
      // An older action reports its own outcome without claiming the shared note.
      if (order === "first-first") await expect(page.locator(".chat-action-note")).toHaveCount(0);
      await finish(names[1]);
      await expect(page.locator("[data-action-status=pending]")).toHaveCount(0);
      await mkdir(shots, { recursive: true });
      await page.screenshot({ path: `${shots}/${width}-${order}.png`, animations: "disabled" });
      await expect(page.locator("[data-action-status=succeeded]")).toHaveCount(2);
      await expect(page.locator("[data-action-status=unknown]")).toHaveCount(0);
      await expect(first).toBeEnabled();
      await expect(second).toBeEnabled();
      await expect(page.locator(".chat-action-note")).toContainText("flight.open_map completed");
      expect(calls).toEqual(["flight.open_pass", "flight.open_map"]);
    });
  }
}

for (const mode of ["http-error", "mismatched-receipt"] as const) {
  test(`an earlier ${mode} stays unknown without replacing the later success note`, async ({ page }) => {
    const { first, second, finish, calls } = await openActions(page);
    await finish("flight.open_map");
    await expect(page.locator("[data-action-status=succeeded]")).toHaveCount(1);
    await finish("flight.open_pass", mode);
    await expect(page.locator("[data-action-status=unknown]")).toHaveCount(1);
    await expect(first).toHaveAttribute("aria-disabled", "true");
    await expect(second).toBeEnabled();
    await expect(page.locator(".chat-action-note")).toContainText("flight.open_map completed");
    expect(calls).toEqual(["flight.open_pass", "flight.open_map"]);
  });
}
