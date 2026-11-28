import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { chooseOption, modelOption } from "./menuSelect";
import { openWidgetPreset, reportPresetPath } from "./openPreset";

const catalog = JSON.parse(await readFile(new URL("../../public/presets/chat-widget/catalog.json", import.meta.url), "utf8"));
const source = catalog.entries[0].artifact;
const hostile = '<img src=x onerror="window.diagnosticInjected=true"><script>window.diagnosticInjected=true</script>';
const models = {
  engine: "live", models: [
    { id: "test/left", provider: "test", model: "left" },
    { id: "test/right", provider: "test", model: "right" },
  ], defaults: { widget: "test/left", report: "test/left" },
};
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type,Accept", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
const usage = { provider: "test", model: "left", input_tokens: 8, output_tokens: 4, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0 };

function diagnostic(runId: string, text = hostile) {
  return {
    schema_version: 1, run_id: runId, run_status: "completed", availability: "available",
    collection_status: "complete", expires_at: "2026-10-18T00:00:00Z", truncated: false,
    stages: [{ sequence: 1, stage: "authoring", attempt: 1, outcome: "success", elapsed_ms: 12,
      raw_text: text, lpml: text, validation: { errors: [] }, qa: null, publish_policy: null,
      timings_ms: { authoring: 12 }, auxiliary_run_id: null, check_error: null, error_code: null }], usage,
  };
}
async function baseRoutes(page: Page, enabled = true) {
  await page.route("**/api/internal/diagnostics/capabilities", (route) => route.fulfill({ json: { enabled } }));
  await page.route("**/api/service/models", (route) => route.fulfill({ json: models, headers: cors }));
  await page.route("**/api/service/*-generations/*/usage", (route) => route.fulfill({ json: usage, headers: cors }));
}
async function sse(route: Route, events: Record<string, unknown>[]) {
  await route.fulfill({ status: 200, headers: cors, contentType: "text/event-stream", body: events.map(event => `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`).join("") });
}
async function widgetResult(route: Route, runId: string) {
  const body = route.request().postDataJSON();
  const artifact = { contract_version: body.contract_version, artifact_id: `artifact_${runId}`, request_id: body.request_id,
    run_id: runId, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol,
    catalog: source.catalog, messages: source.messages, source: { id: "fixture", version: "1" } };
  const shell = { contract_version: body.contract_version, request_id: body.request_id, run_id: runId, stage: "completed" };
  await sse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
}

test("disabled diagnostics remain absent and a request without a run ID does not query", async ({ page }) => {
  await baseRoutes(page, false);
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByRole("button", { name: "View diagnostics", exact: true })).toHaveCount(0);
  await baseRoutes(page, true);
  await page.reload();
  let reads = 0;
  await page.route("**/api/internal/diagnostics/runs/*", route => { reads += 1; return route.abort(); });
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "View diagnostics", exact: true }).click();
  await expect(page.getByText("No run ID was received, so this request has no queryable diagnostic record.")).toBeVisible();
  expect(reads).toBe(0);
});

test("a same-origin private read renders literal text and sends no credential of the page's own", async ({ page }) => {
  await baseRoutes(page);
  let generations = 0;
  const reads: string[] = [];
  await page.route("**/api/internal/diagnostics/runs/*", async route => {
    const request = route.request();
    expect(new URL(request.url()).origin).toBe(new URL(page.url()).origin);
    // The service's relay sends the studio token upstream; the page sends none of its own.
    expect(request.headers().authorization).toBeUndefined();
    expect(request.method()).toBe("GET");
    reads.push(request.url());
    await route.fulfill({ json: diagnostic("run_private_browser"), headers: { "Cache-Control": "no-store" } });
  });
  await page.route("**/api/service/widget-generations/stream", route => { generations += 1; return widgetResult(route, "run_private_browser"); });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "View diagnostics", exact: true }).click();
  expect(await page.locator('input[type="password"]').count()).toBe(0);
  await page.waitForTimeout(50);
  expect(reads).toHaveLength(0);
  await page.getByRole("button", { name: "Read diagnostics", exact: true }).click();
  const material = page.getByLabel("Diagnostic material", { exact: true });
  await expect(material).toBeVisible();
  await material.locator("summary").first().click();
  await expect(material.getByText(hostile, { exact: true }).first()).toBeVisible();
  expect(await material.locator("img,script").count()).toBe(0);
  expect(await page.evaluate(() => (window as Window & { diagnosticInjected?: boolean }).diagnosticInjected)).toBeUndefined();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "View diagnostics", exact: true }).click();
  await expect(material).toHaveCount(0);
  expect(generations).toBe(1);
  expect(reads).toHaveLength(1);
});

test("comparison columns query their own run without generating again", async ({ page }) => {
  await baseRoutes(page);
  const generated: string[] = [];
  const read: string[] = [];
  await page.route("**/api/service/widget-generations/stream", route => {
    const model = route.request().postDataJSON().model as string;
    generated.push(model);
    return widgetResult(route, model === "test/left" ? "run_compare_left" : "run_compare_right");
  });
  await page.route("**/api/internal/diagnostics/runs/*", route => {
    const runId = new URL(route.request().url()).pathname.split("/").at(-1)!;
    read.push(runId);
    return route.fulfill({ json: diagnostic(runId, `actual text for ${runId}`) });
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await chooseOption(page, page.getByRole("combobox", { name: "Left model", exact: true }), modelOption("test/left"));
  await chooseOption(page, page.getByRole("combobox", { name: "Right model", exact: true }), modelOption("test/right"));
  await page.getByRole("button", { name: "Compare selected models", exact: true }).click();
  await page.getByRole("button", { name: "Close options", exact: true }).click();
  const buttons = page.getByRole("button", { name: "View diagnostics", exact: true });
  await expect(buttons).toHaveCount(2);
  for (let index = 0; index < 2; index += 1) {
    const expected = index === 0 ? "run_compare_left" : "run_compare_right";
    await buttons.nth(index).click();
    await page.getByRole("button", { name: "Read diagnostics", exact: true }).click();
    await expect(page.getByLabel("Diagnostic material", { exact: true })).toBeVisible();
    expect(read.at(-1)).toBe(expected);
    await page.getByRole("button", { name: "Close", exact: true }).click();
  }
  expect(generated.sort()).toEqual(["test/left", "test/right"]);
});

for (const terminal of ["failed", "cancelled"] as const) {
  test(`Report ${terminal} keeps the received run ID for a private read`, async ({ page }) => {
    await baseRoutes(page);
    let generations = 0;
    const runId = `run_report_${terminal}`;
    await page.route("**/api/service/report-generations/stream", route => {
      generations += 1;
      const request = route.request().postDataJSON();
      const shell = { contract_version: request.contract_version, request_id: request.request_id, run_id: runId, stage: "authoring" };
      return sse(route, [{ ...shell, sequence: 0, event: "started" }, { ...shell, sequence: 1, event: terminal,
        ...(terminal === "failed" ? { error: { code: "provider", message: "Fixture provider failure", retryable: true } } : { detail: "Fixture cancelled" }) }]);
    });
    let readId: string | null = null;
    await page.route("**/api/internal/diagnostics/runs/*", route => {
      readId = new URL(route.request().url()).pathname.split("/").at(-1)!;
      return route.fulfill({ json: { ...diagnostic(runId), run_status: terminal, collection_status: "incomplete" } });
    });
    await page.goto(reportPresetPath());
    await page.getByRole("button", { name: "Generate", exact: true }).click();
    // The current run's diagnostics are in Options, on the Run tab, under the Run settings.
    await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
    await page.getByRole("button", { name: "View diagnostics", exact: true }).click();
    await page.getByRole("button", { name: "Read diagnostics", exact: true }).click();
    await expect(page.getByLabel("Diagnostic material", { exact: true })).toBeVisible();
    expect(readId).toBe(runId);
    expect(generations).toBe(1);
  });
}
