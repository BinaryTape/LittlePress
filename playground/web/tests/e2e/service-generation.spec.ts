import { CONTRACT_VERSION } from "@littlepress/ui-foundation-contracts/contracts";
import { mkdir, readFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { chooseOption, modelOption } from "./menuSelect";
import { openWidgetPreset, reportPresetPath } from "./openPreset";

const widgetCatalog = JSON.parse(await readFile(new URL("../../public/presets/chat-widget/catalog.json", import.meta.url), "utf8"));
// Widgets built offline from a question's model-supplied material (an answer, or made-up sample data).
const questionOnlyWidgets = JSON.parse(await readFile(new URL("./fixtures/widget-question-only.json", import.meta.url), "utf8"));
const reportCatalog = JSON.parse(await readFile(new URL("../../public/presets/report/catalog.json", import.meta.url), "utf8"));
const reportEntry = reportCatalog.entries.find((entry: Record<string, unknown>) => entry.scenarioId === "marketing-profit-conflict") as any;
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Content-Type", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" };
const shots = "../../build/playground-service-generation";
const serviceCatalog = {
  engine: "live",
  models: [
    { id: "test/widget-default", provider: "test", model: "widget-default" },
    { id: "test/other-model", provider: "test", model: "other-model" },
  ],
  defaults: { widget: "test/widget-default", report: "test/widget-default" },
};

test.beforeEach(async ({ page }) => {
  await page.route("**/api/service/models", (route) => route.fulfill({ json: serviceCatalog }));
});

function eventStream(events: Array<Record<string, unknown>>) {
  return events.map((event) => `event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

async function fulfillSse(route: Route, events: Array<Record<string, unknown>>) {
  await route.fulfill({ status: 200, headers: { ...cors, "Content-Type": "text/event-stream" }, body: eventStream(events) });
}

test("a question without materials gives a Chinese explanation and can recover after adding an answer", async ({ page }) => {
  let requests = 0;
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    requests += 1;
    const body = route.request().postDataJSON();
    if (!body.answer) {
      await route.fulfill({ status: 422, json: { detail: [{ type: "missing_material", loc: ["body"], msg: "answer or data must contain material", input: { ...body, marker: "private-input-marker" } }] } });
      return;
    }
    expect(body.question).toBe("你好");
    expect(body.answer).toBe("你好，欢迎使用 LittlePress。");
    const source = widgetCatalog.entries[0].artifact;
    const artifact = { contract_version: body.contract_version, request_id: body.request_id, run_id: "run_material_recovered", artifact_id: "artifact_material_recovered", revision: 0, surface_id: source.messages[0].createSurface.surfaceId, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
    const shell = { contract_version: body.contract_version, request_id: body.request_id, run_id: artifact.run_id, stage: "complete" };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
  });
  await page.route("**/api/service/widget-generations/*/usage", (route) => route.fulfill({ json: { provider: null, model: null, input_tokens: 0, output_tokens: 0, model_calls: 0, estimated_cost_usd: 0 } }));
  await page.goto("/playground/flow/chat-widget?lang=zh-Hans");
  await page.getByRole("button", { name: "新建组件", exact: true }).click();
  await page.getByRole("textbox", { name: "向 LittlePress 提问", exact: true }).fill("你好");
  await page.getByRole("button", { name: "运行", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("请先补充已有答案或 JSON 数据");
  await expect(page.getByRole("alert")).not.toContainText("private-input-marker");
  await expect(page.getByRole("alert")).not.toContainText("missing_material");
  await expect(page.locator(".chat-widget-host")).not.toContainText("This bundle carries no A2UI");
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/missing-material-zh.png`, animations: "disabled" });
  await page.getByRole("button", { name: "选项", exact: true }).click();
  await page.getByRole("tab", { name: "材料", exact: true }).click();
  await page.getByRole("textbox", { name: "已有答案 · 可选", exact: true }).fill("你好，欢迎使用 LittlePress。");
  await page.getByRole("button", { name: "运行", exact: true }).click();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("button", { name: "历史", exact: true }).click();
  await expect(page.locator(".chat-history-entry")).toHaveCount(1);
  expect(requests).toBe(2);
});

test("a Widget question sent alone is built from the model's material, with a note in either language and from History", async ({ page }) => {
  await mkdir(shots, { recursive: true });
  await page.route("**/api/service/widget-generations/*/usage", (route) => route.fulfill({ json: { provider: "test", model: "widget-default", input_tokens: 900, output_tokens: 300, reasoning_tokens: null, model_calls: 2, estimated_cost_usd: 0.001 } }));
  // Cloud asks the model first and says where the material came from in a progress event.
  const cases = [
    { lang: "zh-Hans", question: "水在多少度沸腾？", textbox: "向 LittlePress 提问", newWidget: "新建组件", run: "运行", history: "历史", stage: "model_knowledge", note: "仅使用模型知识回答，答案可能不是最新", shot: "widget-model-knowledge-zh" },
    { lang: "en", question: "How did our store do this week?", textbox: "Ask LittlePress", newWidget: "New widget", run: "Run", history: "History", stage: "sample_data", note: "The data is illustrative sample data, not real data.", shot: "widget-sample-data-en" },
  ];
  for (const item of cases) {
    let sent: Record<string, any> | null = null;
    await page.unroute("**/api/service/widget-generations/stream");
    await page.route("**/api/service/widget-generations/stream", async (route) => {
      sent = route.request().postDataJSON();
      const runId = `run_${item.shot.replaceAll("-", "_")}`;
      const artifact = { ...questionOnlyWidgets[item.stage], request_id: sent!.request_id, run_id: runId, artifact_id: `artifact_${runId}` };
      const shell = { contract_version: sent!.contract_version, request_id: sent!.request_id, run_id: runId };
      await fulfillSse(route, [
        { ...shell, event: "started", sequence: 0, stage: "accepted" },
        { ...shell, event: "progress", sequence: 1, stage: "authoring" },
        { ...shell, event: "progress", sequence: 2, stage: item.stage, detail: "The model supplied the material." },
        { ...shell, event: "surface", sequence: 3, stage: "validated", artifact },
        { ...shell, event: "completed", sequence: 4, stage: "completed", artifact },
      ]);
    });
    await page.goto(`/playground/flow/chat-widget?lang=${item.lang}`);
    await page.getByRole("button", { name: item.newWidget, exact: true }).click();
    await page.getByRole("textbox", { name: item.textbox, exact: true }).fill(item.question);
    await page.getByRole("button", { name: item.run, exact: true }).click();
    await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
    await expect(page.locator(".chat-material-note")).toHaveText(item.note);
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(sent!.question).toBe(item.question);
    expect(sent!.answer ?? null).toBeNull();
    expect(sent!.data ?? null).toBeNull();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${shots}/${item.shot}-1440.png`, animations: "disabled" });
    // A new widget has no note; reopening the run from History shows it again.
    await page.getByRole("button", { name: item.newWidget, exact: true }).click();
    await expect(page.locator(".chat-material-note")).toHaveCount(0);
    await page.getByRole("button", { name: item.history, exact: true }).click();
    await page.locator(".chat-history-entry").first().click();
    await expect(page.locator(".chat-material-note")).toHaveText(item.note);
  }
});

test("Report explains missing materials in the Chinese interface without echoing the request", async ({ page }) => {
  await page.route("**/api/service/report-generations/stream", (route) => route.fulfill({
    status: 422,
    json: { detail: [{ type: "missing_material", loc: ["body"], msg: "answer or data must contain material", input: { question: "private-report-input" } }] },
  }));
  await page.goto("/playground/flow/report?lang=zh-Hans");
  await page.getByRole("button", { name: "新建报告", exact: true }).click();
  await page.getByRole("textbox", { name: "问题", exact: true }).fill("你好");
  await page.getByRole("button", { name: "生成", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("请先补充已有答案或 JSON 数据");
  await expect(page.getByRole("alert")).not.toContainText("private-report-input");
  await expect(page.getByRole("alert")).not.toContainText("Add an existing answer");
});

test("Widget normal mode sends provided materials through the formal relay", async ({ page }) => {
  await mkdir(shots, { recursive: true });
  await page.route("**/api/service/widget-generations/*/usage", (route) => route.fulfill({ json: { provider: "test", model: "widget-test", input_tokens: 42, output_tokens: 8, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0.001 } }));
  const saved = widgetCatalog.entries[0];
  const source = saved.artifact;
  let formalBody: Record<string, any> | null = null;
  let actionBody: Record<string, any> | null = null;
  let debugCalls = 0;
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    formalBody = route.request().postDataJSON();
    const artifact = {
      contract_version: formalBody!.contract_version,
      artifact_id: "artifact_widget_browser",
      request_id: formalBody!.request_id,
      run_id: "run_widget_browser",
      surface_id: source.messages[0].createSurface.surfaceId,
      revision: 0,
      protocol: source.protocol,
      catalog: source.catalog,
      messages: source.messages,
      source: { id: "littlepress", version: "test" },
    };
    const shell = { contract_version: formalBody!.contract_version, request_id: formalBody!.request_id, run_id: "run_widget_browser", stage: "complete" };
    await fulfillSse(route, [
      { ...shell, event: "started", sequence: 0 },
      { ...shell, event: "surface", sequence: 1, artifact },
      { ...shell, event: "completed", sequence: 2, artifact },
    ]);
  });
  await page.route("**/api/service/widget-generations/run_widget_browser/actions", async (route) => {
    actionBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      headers: { ...cors, "Content-Type": "application/json" },
      body: JSON.stringify({
        status: "simulated",
        invocation_id: actionBody!.invocation_id,
        action_name: actionBody!.action_name,
        result: { accepted: true, simulation: true, opened: true },
      }),
    });
  });
  page.on("request", (request) => {
    if (request.url().includes("/simulate-tool") || request.url().includes("/present-stream")) debugCalls += 1;
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  // The request leaves model out for the default; once the finished run's usage arrives, the page
  // names the model Cloud reports.
  await expect(page.locator(".chat-widget-host")).toHaveAttribute("data-model", "widget-test");
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  await expect(page.getByText(saved.presentation.data.title, { exact: true })).toBeVisible();
  expect(formalBody).toMatchObject({ question: saved.presentation.question, footprint: saved.footprint });
  expect(formalBody!.request_id).toMatch(/^req_widget_/);
  expect(formalBody).not.toHaveProperty("model");
  expect(formalBody).not.toHaveProperty("style_ref");
  expect(debugCalls).toBe(0);
  await page.getByRole("button", { name: "Open boarding pass", exact: true }).click();
  await expect(page.locator(".chat-action-note")).toContainText("completed in the backend demo handler");
  expect(actionBody).toMatchObject({
    request_id: formalBody!.request_id,
    artifact_id: "artifact_widget_browser",
    action_name: "flight.open_pass",
    item_id: null,
    payload: {},
  });
  expect(actionBody!.invocation_id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/widget-formal-1440.png` });

  // Selecting the completed run from history must restore its real correlation IDs.
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.locator(".chat-history-list button").first().click();
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.locator("#options-panel")).toContainText(formalBody!.request_id);
  await expect(page.locator("#options-panel")).toContainText("run_widget_browser");
  await expect(page.locator(".service-usage")).toContainText("widget-test");
  let generationCalls = 0;
  page.on("request", (request) => { if (request.method() === "POST") generationCalls += 1; });
  await chooseOption(page, page.getByRole("combobox", { name: "Web theme" }), "Tonal");
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toHaveAttribute("data-pack", "m3");
  expect(generationCalls).toBe(0);
});

test("a late Widget action response cannot update a newer run", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  let generation = 0;
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    generation += 1;
    const sent = route.request().postDataJSON();
    const runId = `run_action_guard_${generation}`;
    const artifact = {
      contract_version: sent.contract_version,
      artifact_id: `artifact_action_guard_${generation}`,
      request_id: sent.request_id,
      run_id: runId,
      surface_id: source.messages[0].createSurface.surfaceId,
      revision: 0,
      protocol: source.protocol,
      catalog: source.catalog,
      messages: source.messages,
      source: { id: "littlepress", version: "test" },
    };
    const shell = { contract_version: sent.contract_version, request_id: sent.request_id, run_id: runId, stage: "complete" };
    await fulfillSse(route, [
      { ...shell, event: "started", sequence: 0 },
      { ...shell, event: "completed", sequence: 1, artifact },
    ]);
  });
  let finishAction: (() => Promise<void>) | null = null;
  await page.route("**/api/service/widget-generations/run_action_guard_1/actions", async (route) => {
    const sent = route.request().postDataJSON();
    await new Promise<void>((resolve, reject) => {
      finishAction = async () => {
        try {
          await route.fulfill({
            json: {
              status: "simulated",
              invocation_id: sent.invocation_id,
              action_name: sent.action_name,
              result: { accepted: true, simulation: true, opened: true },
            },
          });
          resolve();
        } catch (error) {
          reject(error);
        }
      };
    });
  });

  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const run = page.getByRole("button", { name: "Run", exact: true });
  await run.click();
  await page.getByRole("button", { name: "Open boarding pass", exact: true }).click();
  await expect.poll(() => finishAction !== null).toBe(true);
  await run.click();
  await expect.poll(() => generation).toBe(2);
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  await finishAction!();
  await page.waitForTimeout(100);
  await expect(page.locator(".chat-action-note")).toHaveCount(0);
});

test("a late action from one comparison column cannot replace the newer column result", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  await page.route("**/api/service/widget-generations/*/usage", (route) => route.fulfill({
    json: { provider: "test", model: "comparison", input_tokens: 1, output_tokens: 1, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0 },
  }));
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const sent = route.request().postDataJSON();
    const side = sent.model.endsWith("other-model") ? "right" : "left";
    const runId = `run_action_compare_${side}`;
    const artifact = {
      contract_version: sent.contract_version,
      artifact_id: `artifact_action_compare_${side}`,
      request_id: sent.request_id,
      run_id: runId,
      surface_id: source.messages[0].createSurface.surfaceId,
      revision: 0,
      protocol: source.protocol,
      catalog: source.catalog,
      messages: source.messages,
      source: { id: "littlepress", version: "test" },
    };
    const shell = { contract_version: sent.contract_version, request_id: sent.request_id, run_id: runId, stage: "complete" };
    await fulfillSse(route, [{ ...shell, event: "completed", sequence: 0, artifact }]);
  });

  let releaseLeft: (() => void) | null = null;
  await page.route("**/api/service/widget-generations/*/actions", async (route) => {
    const runId = route.request().url().split("/").at(-2)!;
    const sent = route.request().postDataJSON();
    if (runId.endsWith("left")) {
      await new Promise<void>((resolve) => { releaseLeft = resolve; });
    }
    await route.fulfill({
      json: {
        status: "simulated",
        invocation_id: sent.invocation_id,
        action_name: sent.action_name,
        result: { accepted: true, simulation: true, column: runId.endsWith("left") ? "left" : "right" },
      },
    });
  });

  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Compare selected models", exact: true }).click();
  const left = page.locator("article").filter({ hasText: "run_action_compare_left" });
  const right = page.locator("article").filter({ hasText: "run_action_compare_right" });
  await left.getByRole("button", { name: "Open boarding pass", exact: true }).click();
  await expect.poll(() => releaseLeft !== null).toBe(true);
  await right.getByRole("button", { name: "Open boarding pass", exact: true }).click();
  await expect(page.locator(".chat-action-note")).toContainText('"column":"right"');
  releaseLeft!();
  await page.waitForTimeout(100);
  await expect(page.locator(".chat-action-note")).toContainText('"column":"right"');
});

test("Report normal mode sends the preset through the formal relay and renders its document", async ({ page }) => {
  await mkdir(shots, { recursive: true });
  await page.route("**/api/service/report-generations/*/usage", (route) => route.fulfill({ json: { provider: null, model: null, input_tokens: 0, output_tokens: 0, reasoning_tokens: null, model_calls: 0, estimated_cost_usd: 0 } }));
  let sent: Record<string, any> | null = null;
  let debugCalls = 0;
  await page.route("**/api/service/report-generations/stream", async (route) => {
    sent = route.request().postDataJSON();
    const shell = { contract_version: sent!.contract_version, request_id: sent!.request_id, run_id: "run_report_browser", stage: "complete" };
    await fulfillSse(route, [
      { ...shell, event: "started", sequence: 0 },
      { ...shell, event: "completed", sequence: 1, report: reportEntry.result.document, answer: reportEntry.result.answer },
    ]);
  });
  page.on("request", (request) => {
    if (request.url().includes("/reports/simulate") || request.url().includes("/reports/stream")) debugCalls += 1;
  });
  await page.goto(reportPresetPath());
  // The model is in the composer row, right after Options: its short ID, without the Default tag.
  const model = page.locator(".report-composer").getByRole("combobox", { name: "Report model", exact: true });
  await expect(model).toHaveText("widget-default");
  await chooseOption(page, model, modelOption("test/other-model"));
  await expect(model).toHaveText("other-model");
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".report-generate-status")).toContainText("Done. The new report is on screen");
  // The strip above the report names the material, the time the browser saw and the model sent.
  const facts = page.getByLabel("Run summary");
  await expect(facts.locator("dt")).toHaveText(["Input", "Observed total", "Model"]);
  // The model shows its short ID, as the composer chip does; the full ID is the tooltip.
  await expect(facts.locator("dd")).toHaveText(["Provided materials", /^\d+ ms$/, "other-model"]);
  await expect(facts.locator("dd").nth(2)).toHaveAttribute("title", "test/other-model");
  await expect(facts.locator("small")).toHaveText(["Answer or data in the request", "Browser to final event", "Complete"]);
  await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
  const options = page.getByRole("complementary", { name: "Options", exact: true });
  // The Run settings no longer carry the model.
  await expect(options.getByRole("combobox", { name: "Report model" })).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(reportEntry.result.document.title);
  await expect(page.locator(".report-body").getByRole("heading", { level: 2 }).first()).toBeVisible();
  expect(sent!.request_id).toMatch(/^req_report_/);
  expect(sent!.question).toBe(reportCatalog.scenarios[0].request.question);
  expect(sent!.model).toBe("test/other-model");
  expect(debugCalls).toBe(0);
  // Usage, the run's IDs, diagnostics and the Web theme are in Options, on the Run tab.
  await expect(options.getByRole("tab", { name: "Run", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(options.locator(".service-usage")).toContainText("No model call");
  await expect(options.locator(".options-facts")).toContainText(sent!.request_id);
  await expect(options.locator(".options-facts")).toContainText("run_report_browser");
  let generationCalls = 0;
  page.on("request", (request) => { if (request.method() === "POST") generationCalls += 1; });
  await chooseOption(page, options.getByRole("combobox", { name: "Web theme" }), "Editorial");
  await expect(page.locator(".report-body .a2ui-surface")).toHaveAttribute("data-pack", "editorial");
  expect(generationCalls).toBe(0);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${shots}/report-formal-1440.png` });
  await options.getByRole("tab", { name: "Request", exact: true }).click();
  await page.getByRole("button", { name: "Show more", exact: true }).click();
  await page.getByText("Request as JSON", { exact: true }).click();
  await expect(page.locator(".report-request-json pre")).toContainText(sent!.request_id);
  await expect(page.locator(".report-request-json pre")).toContainText(`"contract_version":"${sent!.contract_version}"`);
});

test("a question sent alone gets a report whose material came from the model, with a note in either language", async ({ page }) => {
  await mkdir(shots, { recursive: true });
  await page.route("**/api/service/report-generations/*/usage", (route) => route.fulfill({ json: { provider: "test", model: "widget-default", input_tokens: 1700, output_tokens: 360, reasoning_tokens: null, model_calls: 2, estimated_cost_usd: 0.002 } }));
  // Cloud names where the model's material came from as the report's one source.
  const cases = [
    { lang: "zh-Hans", question: "搜索今天的美国头条，做一个简报", textbox: "问题", newReport: "新建报告", generate: "生成", source: { id: "model-knowledge", label: "模型知识", mock: false }, note: "仅使用模型知识回答，答案可能不是最新", shot: "report-model-knowledge-zh" },
    { lang: "en", question: "How did our regions sell this week?", textbox: "Question", newReport: "New report", generate: "Generate", source: { id: "sample-data", label: "Illustrative sample data", mock: true }, note: "The data is illustrative sample data, not real data.", shot: "report-sample-data-en" },
  ];
  for (const item of cases) {
    let sent: Record<string, any> | null = null;
    await page.unroute("**/api/service/report-generations/stream");
    await page.route("**/api/service/report-generations/stream", async (route) => {
      sent = route.request().postDataJSON();
      const shell = { contract_version: sent!.contract_version, request_id: sent!.request_id, run_id: `run_${item.shot.replaceAll("-", "_")}`, stage: "complete" };
      const report = { ...reportEntry.result.document, question: item.question, sources: [item.source] };
      await fulfillSse(route, [
        { ...shell, event: "started", sequence: 0 },
        { ...shell, event: "completed", sequence: 1, report, answer: reportEntry.result.answer },
      ]);
    });
    await page.goto(reportPresetPath(undefined, `lang=${item.lang}`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator(".report-material-note"), "a preset written from real material has no note").toHaveCount(0);
    await page.getByRole("button", { name: item.newReport, exact: true }).click();
    await page.getByRole("textbox", { name: item.textbox, exact: true }).fill(item.question);
    await page.getByRole("button", { name: item.generate, exact: true }).click();
    await expect(page.locator(".report-material-note")).toHaveText(item.note);
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(sent!.question).toBe(item.question);
    expect(sent!.answer).toBeUndefined();
    expect(sent!.data).toBeUndefined();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${shots}/${item.shot}-1440.png` });
  }
});

test("the model menu shows short names, tags the default, works by keyboard and leaves model out for the default", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  const sent: Record<string, any>[] = [];
  await page.route("**/api/service/widget-generations/*/usage", (route) => route.fulfill({ json: { provider: null, model: null, input_tokens: 0, output_tokens: 0, reasoning_tokens: null, model_calls: 0, estimated_cost_usd: 0 } }));
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: `run_menu_${sent.length}`, stage: "complete" };
    const artifact = { contract_version: CONTRACT_VERSION, artifact_id: `artifact_menu_${sent.length}`, request_id: body.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
  });
  await page.goto("/playground/flow/chat-widget");
  await page.locator(".chat-composer").getByRole("textbox").fill("Is my flight to Lisbon on time?");
  // The model is the chip in the composer row: its short ID, and the full ID as its tooltip.
  const model = page.locator(".chat-composer").getByRole("combobox", { name: "Widget model", exact: true });
  await expect(model).toHaveText("widget-default");
  await expect(model).toHaveAttribute("title", "test/widget-default");
  // The chevron sits in the middle of the field's height (it used to sit low in the native select).
  const field = (await model.boundingBox())!;
  const chevron = (await model.locator("svg").boundingBox())!;
  expect(Math.abs((chevron.y + chevron.height / 2) - (field.y + field.height / 2))).toBeLessThanOrEqual(1);

  // Keyboard: open with Enter, move with the arrows, choose with Enter; focus returns to the field.
  await model.focus();
  await page.keyboard.press("Enter");
  const list = page.getByRole("listbox");
  await expect(list.getByRole("option")).toHaveCount(2);
  await expect(list.getByRole("option").first()).toContainText("widget-default");
  await expect(list.getByRole("option").first().locator("span", { hasText: /^Default$/ })).toBeVisible();
  await expect(list.getByRole("option").first()).toContainText("test/widget-default");
  // The list opens above the chip, since the composer sits at the bottom of the window.
  expect((await list.boundingBox())!.y + (await list.boundingBox())!.height).toBeLessThanOrEqual((await model.boundingBox())!.y);
  await expect(list.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(list).toHaveCount(0);
  await expect(model).toBeFocused();
  await expect(model).toHaveText("other-model");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  expect(sent[0].model).toBe("test/other-model");

  // The entry tagged Default is the deployment default: the request leaves model out, as before.
  await chooseOption(page, model, modelOption("test/widget-default"));
  await expect(model).toHaveText("widget-default");
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => sent.length).toBe(2);
  expect(sent[1]).not.toHaveProperty("model");
});

for (const width of [360, 390, 900, 901, 1100, 1200, 1201, 1440]) {
  test(`the composer row holds Options, the model and send, and Options has no model field at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/playground/flow/chat-widget");
    await openWidgetPreset(page);
    const composer = page.locator(".chat-composer");
    const summaryColumn = page.locator('[class~="@container/run-summary"]');
    const summary = page.locator(".run-facts-trigger");
    const facts = page.locator("dl.run-facts");
    const expectFactsForColumn = async () => {
      const available = (await summaryColumn.boundingBox())!.width;
      if (available <= 680) {
        await expect(summary).toHaveAttribute("aria-expanded", "false");
        await expect(facts).toBeHidden();
      } else {
        await expect(summary).toHaveCount(0);
        await expect(facts).toBeVisible();
      }
    };
    await expectFactsForColumn();
    await expect(composer.getByRole("textbox")).toHaveCount(1);
    await expect(composer.getByRole("combobox")).toHaveCount(1);
    // The short name, not the full ID.
    await expect(composer).not.toContainText("test/widget-default");
    const trigger = composer.getByRole("button", { name: "Options", exact: true });
    await expect(trigger).toBeVisible();
    const box = (await trigger.boundingBox())!;
    // 44 px touch targets on a narrow window, 36 px (the send button's size) on a wide one.
    expect(Math.round(box.width)).toBe(width <= 900 ? 44 : 36);
    expect(Math.round(box.height)).toBe(width <= 900 ? 44 : 36);
    // The model chip follows Options in the same row as send, as tall as both.
    const model = composer.getByRole("combobox", { name: "Widget model", exact: true });
    const chip = (await model.boundingBox())!;
    const run = composer.getByRole("button", { name: "Run", exact: true });
    await expect(run).toBeVisible();
    const send = (await run.boundingBox())!;
    expect(chip.x).toBeGreaterThanOrEqual(box.x + box.width);
    expect(chip.x - (box.x + box.width)).toBeLessThanOrEqual(8);
    expect(chip.x + chip.width).toBeLessThan(send.x);
    expect(Math.round(chip.height)).toBe(width <= 900 ? 44 : 36);
    expect(Math.abs((chip.y + chip.height / 2) - (send.y + send.height / 2))).toBeLessThanOrEqual(1);
    await chooseOption(page, model, modelOption("test/other-model"));
    await expect(model).toHaveText("other-model");
    const before = (await page.locator(".chat-workbench").boundingBox())!.width;
    await trigger.click();
    const options = page.getByRole(width <= 1200 ? "dialog" : "complementary", { name: "Options", exact: true });
    await expect(options.getByRole("tab", { name: "Run", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(options.getByRole("tab", { name: "Run", exact: true })).toBeFocused();
    await expect(options.getByRole("combobox", { name: "Widget model" })).toHaveCount(0);
    const after = (await page.locator(".chat-workbench").boundingBox())!.width;
    expect(before - after).toBeCloseTo(width <= 1200 ? 0 : 344, 0);
    if (width > 1200) await expectFactsForColumn();
    // Escape closes the sheet; the column closes with its close button. Focus goes back to Options.
    if (width <= 1200) await page.keyboard.press("Escape");
    else await options.getByRole("button", { name: "Close options", exact: true }).click();
    await expect(trigger).toBeFocused();
    await expectFactsForColumn();
  });
}

test("formal HTTP errors are shown without opening debug tools", async ({ page }) => {
  await page.route("**/api/service/widget-generations/stream", (route) => route.fulfill({
    status: 503,
    headers: { ...cors, "Content-Type": "application/json" },
    body: JSON.stringify({ error: { code: "configuration", message: "Configure the Playground generation service.", retryable: false, details: [] } }),
  }));
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Configure the Playground generation service.");
});

test("a live catalog without a default requires a choice and a removed choice stays stale", async ({ page }) => {
  let catalogReads = 0;
  let modelRemoved = false;
  let posts = 0;
  await page.route("**/api/service/models", (route) => {
    catalogReads += 1;
    return route.fulfill({ json: modelRemoved
      ? { engine: "live", models: [serviceCatalog.models[1]], defaults: { widget: null, report: null } }
      : { engine: "live", models: serviceCatalog.models, defaults: { widget: null, report: null } } });
  });
  await page.route("**/api/service/widget-generations/stream", (route) => {
    posts += 1;
    modelRemoved = true;
    return route.fulfill({
      status: 422,
      headers: { ...cors, "Content-Type": "application/json" },
      body: JSON.stringify({ error: { code: "validation", message: "Unknown model.", retryable: false, details: [{ code: "unknown_model", path: "/model", message: "Unknown model." }] } }),
    });
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const run = page.getByRole("button", { name: "Run", exact: true });
  await expect(run).toBeDisabled();
  // Without a default the line above the composer asks for a model, and the model menu, not the
  // Options button, is marked: that is where the choice is made.
  const note = page.locator(".chat-composer .run-settings-note");
  await expect(note).toHaveText("Choose a model to run.");
  await expect(run).toHaveAttribute("aria-describedby", "widget-run-settings-note");
  const trigger = page.locator(".chat-composer").getByRole("button", { name: "Options", exact: true });
  await expect(trigger).not.toHaveAttribute("data-attention");
  const model = page.locator(".chat-composer").getByRole("combobox", { name: "Widget model" });
  await expect(model).toHaveText("Select a model");
  await expect(model).toHaveAttribute("aria-invalid", "true");
  await expect(model).toHaveAttribute("aria-describedby", "widget-run-settings-note");
  await chooseOption(page, model, modelOption("test/widget-default"));
  await expect(model).toHaveText("widget-default");
  await expect(model).not.toHaveAttribute("aria-invalid");
  await expect(run).toBeEnabled();
  await expect(note).toBeEmpty();
  await run.click();
  await expect(page.getByRole("alert")).toContainText("Unknown model.");
  await expect(model).toHaveText("Select this model again");
  await expect(model).toHaveAttribute("aria-invalid", "true");
  await expect(note).toHaveText("The selected model is no longer available. Choose again before running.");
  await expect(trigger).not.toHaveAttribute("data-attention");
  await expect(run).toBeDisabled();
  expect(posts).toBe(1);
  expect(catalogReads).toBeGreaterThanOrEqual(2);
});

test("a failed formal Widget stream removes its partial artifact", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  const saved = widgetCatalog.entries[0];
  const source = saved.artifact;
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const sent = route.request().postDataJSON();
    const artifact = {
      contract_version: sent.contract_version,
      artifact_id: "artifact_widget_partial",
      request_id: sent.request_id,
      run_id: "run_widget_partial",
      surface_id: source.messages[0].createSurface.surfaceId,
      revision: 0,
      protocol: source.protocol,
      catalog: source.catalog,
      messages: source.messages,
      source: { id: "littlepress", version: "test" },
    };
    const shell = { contract_version: sent.contract_version, request_id: sent.request_id, run_id: "run_widget_partial", stage: "authoring" };
    await fulfillSse(route, [
      { ...shell, event: "started", sequence: 0 },
      { ...shell, event: "surface", sequence: 1, artifact },
      { ...shell, event: "failed", sequence: 2, error: { code: "provider", message: "Provider stopped after a partial Widget.", retryable: true } },
    ]);
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Provider stopped after a partial Widget.");
  await expect(page.getByText(saved.presentation.data.title, { exact: true })).toHaveCount(0);
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toHaveCount(0);
  await expect(page.locator(".chat-widget-host")).not.toContainText("No surface");
  const summary = page.getByRole("button", { name: "Run summary", exact: true });
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  const status = summary.getByRole("status");
  await expect(status).toContainText(/^Failed ·/);
  // Check the painted prefix, not only textContent: an ellipsis must not hide the failure.
  expect(await status.evaluate((element) => {
    const range = document.createRange();
    range.setStart(element.firstChild!, 0);
    range.setEnd(element.firstChild!, "Failed".length);
    const fragment = range.getBoundingClientRect();
    const bounds = element.getBoundingClientRect();
    return fragment.left >= bounds.left && fragment.right <= bounds.right;
  })).toBe(true);
  await summary.click();
  const facts = page.locator("dl.run-facts");
  await expect(facts).toBeVisible();
  await expect(facts.locator("small").nth(2)).toHaveText("Failed");
  await expect(facts.locator("dd").nth(1)).toHaveText("—");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(summary).toHaveCount(0);
  await page.setViewportSize({ width: 1201, height: 1000 });
  await page.locator(".chat-composer").getByRole("button", { name: "Options", exact: true }).click();
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await expect(facts.locator("small").nth(2)).toHaveText("Failed");
  await page.getByRole("complementary", { name: "Options", exact: true }).getByRole("button", { name: "Close options", exact: true }).click();
  await page.setViewportSize({ width: 320, height: 844 });
  await expect(summary).toHaveAttribute("aria-expanded", "true");
  await summary.click();
  await expect(status).toContainText(/^Failed ·/);
});

test("a single Widget EOF retires its partial and waits for manual usage retry", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const sent = route.request().postDataJSON();
    const shell = { contract_version: sent.contract_version, request_id: sent.request_id, run_id: "run_widget_eof", stage: "authoring" };
    const temporaryMessages = JSON.parse(JSON.stringify(source.messages).replaceAll(widgetCatalog.entries[0].presentation.data.title, "TEMPORARY EOF SURFACE"));
    const partial = { contract_version: sent.contract_version, artifact_id: "artifact_widget_eof", request_id: sent.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: temporaryMessages, source: { id: "littlepress", version: "test" } };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "surface", sequence: 1, artifact: partial }]);
  });
  let usageReads = 0;
  await page.route("**/api/service/widget-generations/run_widget_eof/usage", (route) => {
    usageReads += 1;
    return route.fulfill({ json: { provider: "test", model: "manual", input_tokens: 1, output_tokens: 1, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0 } });
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("The generation stream ended before a final result arrived.");
  await expect(page.getByText("TEMPORARY EOF SURFACE", { exact: true })).toHaveCount(0);
  await expect(page.getByText("The server terminal state is unknown.", { exact: true })).toBeVisible();
  expect(usageReads).toBe(0);
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => usageReads).toBe(1);
  await expect(page.locator(".service-usage")).toContainText("manual");
});

test("cancelling a formal Report run aborts its relay request", async ({ page }) => {
  await page.addInitScript((contractVersion) => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!String(input).includes("/api/service/report-generations/stream")) return original(input, init);
      const encoder = new TextEncoder();
      let controller: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(value) {
          controller = value;
          value.enqueue(encoder.encode(`event: started\ndata: ${JSON.stringify({ contract_version: contractVersion, event: "started", request_id: "req_report_cancel", run_id: "run_report_cancel", sequence: 0, stage: "authoring" })}\n\n`));
        },
      });
      init?.signal?.addEventListener("abort", () => {
        (window as any).__formalReportAborted = true;
        controller.error(new DOMException("Aborted", "AbortError"));
      }, { once: true });
      return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    };
  }, CONTRACT_VERSION);
  await page.goto(reportPresetPath());
  // The button turns on once the preset and the model list are read; a click before that can
  // scroll the page, which folds the composer away from under it.
  const generate = page.getByRole("button", { name: "Generate", exact: true });
  await expect(generate).toBeEnabled();
  await generate.click();
  // Generate itself turns into Stop: there is no separate Cancel button.
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeVisible();
  await expect(generate).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  await stop.click();
  await expect(page.locator(".report-generate-status")).toContainText("Stopped");
  await expect(generate).toBeFocused();
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__formalReportAborted))).toBe(true);
});

test("Widget queries final usage only after the stream finishes with Options already open", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  await page.addInitScript(({ source, version }) => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!String(input).includes("/api/service/widget-generations/stream")) return original(input, init);
      const request = JSON.parse(String(init?.body));
      const shell = { contract_version: version, request_id: request.request_id, run_id: "run_delayed_usage", stage: "authoring" };
      const artifact = { contract_version: version, artifact_id: "artifact_delayed_usage", request_id: request.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
      const encoder = new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          const emit = (event: Record<string, unknown>) => controller.enqueue(encoder.encode(`event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`));
          emit({ ...shell, event: "started", sequence: 0 });
          (window as any).__finishUsageRun = () => {
            emit({ ...shell, event: "completed", sequence: 1, artifact });
            controller.close();
          };
        },
      }), { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    };
  }, { source, version: CONTRACT_VERSION });
  let usageReads = 0;
  await page.route("**/api/service/widget-generations/*/usage", (route) => {
    usageReads += 1;
    return route.fulfill({ json: { provider: "test", model: "delayed-test", input_tokens: 1, output_tokens: 2, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0 } });
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator("#options-panel")).toContainText("run_delayed_usage");
  expect(usageReads).toBe(0);
  await page.evaluate(() => (window as any).__finishUsageRun());
  await expect(page.locator(".service-usage")).toContainText("delayed-test");
  expect(usageReads).toBe(1);
});

test("offline generation omits model and disables formal comparison", async ({ page }) => {
  await page.route("**/api/service/models", (route) => route.fulfill({
    json: { engine: "offline", models: serviceCatalog.models, defaults: serviceCatalog.defaults },
  }));
  const source = widgetCatalog.entries[0].artifact;
  let sent: Record<string, unknown> | null = null;
  let reportSent: Record<string, unknown> | null = null;
  await page.route("**/api/service/*-generations/*/usage", (route) => route.fulfill({ json: { provider: null, model: null, input_tokens: 0, output_tokens: 0, reasoning_tokens: null, model_calls: 0, estimated_cost_usd: 0 } }));
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    sent = route.request().postDataJSON();
    const shell = { contract_version: CONTRACT_VERSION, request_id: sent!.request_id, run_id: "run_offline", stage: "complete" };
    const artifact = { contract_version: CONTRACT_VERSION, artifact_id: "artifact_offline", request_id: sent!.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  // The offline engine has no model to choose: its place in the composer row says so.
  await expect(page.locator(".chat-composer").getByText("Offline engine", { exact: true })).toBeVisible();
  await expect(page.locator(".chat-composer").getByRole("combobox")).toHaveCount(0);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await expect(page.getByText("Comparison is unavailable for the offline engine.")).toBeVisible();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  expect(sent).not.toHaveProperty("model");

  await page.route("**/api/service/report-generations/stream", async (route) => {
    reportSent = route.request().postDataJSON();
    const shell = { contract_version: CONTRACT_VERSION, request_id: reportSent!.request_id, run_id: "run_report_offline", stage: "complete" };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, report: reportEntry.result.document, answer: reportEntry.result.answer }]);
  });
  await page.goto(reportPresetPath());
  await expect(page.locator(".report-composer").getByText("Offline engine", { exact: true })).toBeVisible();
  await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".report-generate-status")).toContainText("Done. The new report is on screen");
  await expect(page.getByText(/Generated at/)).toContainText("Engine (offline)");
  await expect(page.getByText(/Generated at/)).not.toContainText("test/widget-default");
  expect(reportSent).not.toHaveProperty("model");
  await page.getByRole("button", { name: "Paste a request" }).click();
  await expect(page.getByText("The model chosen below replaces every top-level model in pasted JSON. The deployment default removes it. Nested model fields stay unchanged.", { exact: true })).toBeVisible();
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/review-offline-report-model-and-paste-note.png` });
});

test("Report paste mode explains that the picker owns every top-level model", async ({ page }) => {
  const english = "The model chosen below replaces every top-level model in pasted JSON. The deployment default removes it. Nested model fields stay unchanged.";
  const chinese = "下面选的模型会替换粘贴 JSON 中所有顶层 model；选部署默认模型会删除这些字段。嵌套的 model 字段不会改变。";
  await page.goto("/playground/flow/report");
  await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Paste a request" }).click();
  await expect(page.getByText(english, { exact: true })).toBeVisible();
  await page.evaluate(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "zh" })));
  await page.reload();
  await page.locator(".report-composer").getByRole("button", { name: "选项", exact: true }).click();
  await page.getByRole("button", { name: "粘贴请求" }).click();
  await expect(page.getByText(chinese, { exact: true })).toBeVisible();
});

test("Widget history keeps the run's default-model identity after the catalog changes", async ({ page }) => {
  let currentDefault = "test/widget-default";
  let generation = 0;
  const source = widgetCatalog.entries[0].artifact;
  await page.route("**/api/service/models", (route) => route.fulfill({ json: {
    ...serviceCatalog,
    defaults: { ...serviceCatalog.defaults, widget: currentDefault },
  } }));
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    generation += 1;
    if (generation === 2) {
      currentDefault = "test/other-model";
      await route.fulfill({
        status: 422,
        headers: { ...cors, "Content-Type": "application/json" },
        body: JSON.stringify({ error: { code: "validation", message: "Unknown model.", retryable: false, details: [{ code: "unknown_model", path: "/model", message: "Unknown model." }] } }),
      });
      return;
    }
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: "run_history_default", stage: "complete" };
    const artifact = { contract_version: CONTRACT_VERSION, artifact_id: "artifact_history_default", request_id: body.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("Unknown model.");
  await page.getByRole("button", { name: "History", exact: true }).click();
  await page.locator(".chat-history-list button").first().click();
  await expect(page.getByLabel("Run summary")).toContainText("widget-default");
  await expect(page.getByLabel("Run summary")).not.toContainText("other-model");
});

test("the run facts name the deployment default until the finished run's usage names the model Cloud used", async ({ page }) => {
  // Widget and Report have different defaults here, so each page has to name its own.
  await page.route("**/api/service/models", (route) => route.fulfill({ json: {
    ...serviceCatalog,
    defaults: { widget: "test/widget-default", report: "test/other-model" },
  } }));
  // Each product's usage waits until the test lets it answer, with a model unlike the default.
  const usageReads = { widget: 0, report: 0 };
  const held = new Map<string, () => void>();
  await page.route("**/api/service/*-generations/*/usage", async (route) => {
    const product = route.request().url().includes("/report-generations/") ? "report" : "widget";
    usageReads[product] += 1;
    await new Promise<void>((release) => held.set(product, release));
    await route.fulfill({ json: { provider: "test", model: `cloud-${product}-model`, input_tokens: 3, output_tokens: 4, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0.001 } });
  });
  const source = widgetCatalog.entries[0].artifact;
  const sent: Record<string, any>[] = [];
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: "run_widget_default_model", stage: "complete" };
    const artifact = { contract_version: CONTRACT_VERSION, artifact_id: "artifact_widget_default_model", request_id: body.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
  });
  await page.route("**/api/service/report-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: "run_report_default_model", stage: "complete" };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, report: reportEntry.result.document, answer: reportEntry.result.answer }]);
  });

  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  // While the usage is on its way, the strip names the default the catalog gave.
  const widgetModel = page.getByLabel("Run summary").locator("dd").nth(2);
  await expect(widgetModel).toHaveText("widget-default");
  await expect(widgetModel).toHaveAttribute("title", "test/widget-default");
  await expect.poll(() => held.has("widget")).toBe(true);
  held.get("widget")!();
  await expect(widgetModel).toHaveText("cloud-widget-model");

  await page.goto(reportPresetPath());
  // Options holds the Usage panel and the "Generated at … with …" line, which names the model too.
  await page.locator(".report-composer").getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Generate", exact: true }).click();
  await expect(page.locator(".report-generate-status")).toContainText("Done. The new report is on screen");
  const reportModel = page.getByLabel("Run summary").locator("dd").nth(2);
  await expect(reportModel).toHaveText("other-model");
  await expect(reportModel).toHaveAttribute("title", "test/other-model");
  await expect(page.getByText(/Generated at/)).toContainText("test/other-model");
  await expect.poll(() => held.has("report")).toBe(true);
  held.get("report")!();
  await expect(reportModel).toHaveText("cloud-report-model");
  await expect(page.getByText(/Generated at/)).toContainText("cloud-report-model");
  await expect(page.locator(".service-usage")).toContainText("cloud-report-model");
  // The strip and the open Usage panel share one usage read.
  expect(usageReads).toEqual({ widget: 1, report: 1 });
  expect(sent.map((body) => "model" in body)).toEqual([false, false]);
});

test("a usage answer that arrives late for an earlier run does not rename the run on screen", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  let runs = 0;
  let releaseFirst: (() => void) | null = null;
  await page.route("**/api/service/widget-generations/*/usage", async (route) => {
    const runId = route.request().url().split("/").at(-2)!;
    if (runId === "run_late_1") await new Promise<void>((release) => { releaseFirst = release; });
    await route.fulfill({ json: { provider: "test", model: `model-of-${runId}`, input_tokens: 3, output_tokens: 4, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0.001 } });
  });
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    runs += 1;
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: `run_late_${runs}`, stage: "complete" };
    const artifact = { contract_version: CONTRACT_VERSION, artifact_id: `artifact_late_${runs}`, request_id: body.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const model = page.getByLabel("Run summary").locator("dd").nth(2);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(model).toHaveText("widget-default");
  await expect.poll(() => releaseFirst !== null).toBe(true);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(model).toHaveText("model-of-run_late_2");
  const late = page.waitForResponse((response) => response.url().includes("/run_late_1/usage"));
  releaseFirst!();
  await late;
  await page.waitForTimeout(200);
  await expect(model).toHaveText("model-of-run_late_2");
});
test("a usage read that comes before the run is finished (409) is asked once more; other failures are not", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  const usageReads: Record<string, number> = {};
  await page.route("**/api/service/widget-generations/*/usage", async (route) => {
    const runId = route.request().url().split("/").at(-2)!;
    usageReads[runId] = (usageReads[runId] ?? 0) + 1;
    // The first run is not finished at Cloud on the first read; the second run's usage is down.
    if (runId === "run_usage_retry_1" && usageReads[runId] === 1) {
      await route.fulfill({ status: 409, json: { error: { code: "usage_not_ready", message: "The run has not finished yet.", retryable: true, details: [] } } });
    } else if (runId === "run_usage_retry_2") {
      await route.fulfill({ status: 503, json: { error: { code: "upstream_unavailable", message: "Down.", retryable: true, details: [] } } });
    } else {
      await route.fulfill({ json: { provider: "test", model: "cloud-after-retry", input_tokens: 3, output_tokens: 4, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0.001 } });
    }
  });
  let runs = 0;
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    runs += 1;
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: `run_usage_retry_${runs}`, stage: "complete" };
    const artifact = { contract_version: CONTRACT_VERSION, artifact_id: `artifact_usage_retry_${runs}`, request_id: body.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const model = page.getByLabel("Run summary").locator("dd").nth(2);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect(model).toHaveText("widget-default");
  await expect(model).toHaveText("cloud-after-retry");
  expect(usageReads.run_usage_retry_1).toBe(2);

  await page.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => usageReads.run_usage_retry_2).toBe(1);
  // Longer than the 1.5 s pause a 409 gets: a 503 is not asked again.
  await page.waitForTimeout(2000);
  expect(usageReads.run_usage_retry_2).toBe(1);
  await expect(model).toHaveText("widget-default");
});

test("formal Widget comparison keeps success, failure, IDs, and terminal usage independent", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  const sent: Record<string, any>[] = [];
  const usageRuns: string[] = [];
  let oldDebugCalls = 0;
  await page.route("**/api/service/widget-generations/*/usage", (route) => {
    const runId = route.request().url().split("/").at(-2)!;
    usageRuns.push(runId);
    return route.fulfill({ json: { provider: "test", model: runId, input_tokens: 3, output_tokens: 4, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0.002 } });
  });
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const suffix = body.model.endsWith("other-model") ? "right" : "left";
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: `run_compare_${suffix}`, stage: "complete" };
    if (suffix === "right") {
      const partial = { contract_version: CONTRACT_VERSION, artifact_id: "artifact_compare_right_partial", request_id: body.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
      await fulfillSse(route, [
        { ...shell, event: "started", sequence: 0 },
        { ...shell, event: "surface", sequence: 1, artifact: partial },
        { ...shell, event: "failed", sequence: 2, error: { code: "provider", message: "Right model failed.", retryable: true, details: [] } },
      ]);
      return;
    }
    const artifact = { contract_version: CONTRACT_VERSION, artifact_id: "artifact_compare_left", request_id: body.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
  });
  page.on("request", (request) => {
    if (request.url().includes("/v0.1/providers") || request.url().includes("/simulate-tool") || request.url().includes("/widgets/present")) oldDebugCalls += 1;
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Compare selected models", exact: true }).click();
  await expect(page.getByText("Right model failed.", { exact: true })).toBeVisible();
  await expect(page.locator(".a2ui-surface")).toHaveCount(1);
  await expect.poll(() => usageRuns.sort()).toEqual(["run_compare_left", "run_compare_right"]);
  expect(sent).toHaveLength(2);
  expect(new Set(sent.map((body) => body.request_id)).size).toBe(2);
  expect(new Set(sent.map((body) => body.model))).toEqual(new Set(["test/widget-default", "test/other-model"]));
  const stripped = sent.map(({ request_id: _requestId, model: _model, ...material }) => material);
  expect(stripped[0]).toEqual(stripped[1]);
  expect(oldDebugCalls).toBe(0);
  await chooseOption(page, page.getByRole("combobox", { name: "Web theme" }), "Tonal");
  await expect(page.locator(".a2ui-surface")).toHaveAttribute("data-pack", "m3");
  expect(sent).toHaveLength(2);
});

test("comparing a question sent alone keeps each column's own material note", async ({ page }) => {
  await page.route("**/api/service/widget-generations/*/usage", (route) => route.fulfill({ json: { provider: "test", model: "m", input_tokens: 3, output_tokens: 4, reasoning_tokens: null, model_calls: 2, estimated_cost_usd: 0.002 } }));
  // Each model answers the question on its own, so the two columns may get different material.
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    const stage = body.model.endsWith("other-model") ? "sample_data" : "model_knowledge";
    const runId = `run_compare_${stage}`;
    const artifact = { ...questionOnlyWidgets[stage], request_id: body.request_id, run_id: runId, artifact_id: `artifact_${runId}` };
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: runId };
    await fulfillSse(route, [
      { ...shell, event: "started", sequence: 0, stage: "accepted" },
      { ...shell, event: "progress", sequence: 1, stage },
      { ...shell, event: "completed", sequence: 2, stage: "completed", artifact },
    ]);
  });
  await page.goto("/playground/flow/chat-widget?lang=en");
  await page.getByRole("button", { name: "New widget", exact: true }).click();
  await page.getByRole("textbox", { name: "Ask LittlePress", exact: true }).fill("How did our store do this week?");
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Compare selected models", exact: true }).click();
  await expect(page.locator(".a2ui-surface")).toHaveCount(2);
  await expect(page.locator(".chat-material-note")).toHaveText([
    "Answered from the model's own knowledge only; it may not be up to date.",
    "The data is illustrative sample data, not real data.",
  ]);
  // The run summary and the Options facts name both sources, not "Provided materials".
  await expect(page.getByLabel("Run summary", { exact: true })).toContainText("Model knowledge or sample data");
  await expect(page.getByText("Model knowledge or sample data", { exact: true })).toHaveCount(2);
  await expect(page.getByText("Provided materials", { exact: true })).toHaveCount(0);
});

test("cancelling a formal comparison ignores late column events and lets usage retry", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  await page.addInitScript(({ source, version }) => {
    const original = window.fetch.bind(window);
    let column = 0;
    const finishers: Array<() => void> = [];
    window.fetch = (input, init) => {
      if (!String(input).includes("/api/service/widget-generations/stream")) return original(input, init);
      const request = JSON.parse(String(init?.body));
      const index = column++;
      const runId = `run_late_${index}`;
      const shell = { contract_version: version, request_id: request.request_id, run_id: runId, stage: "authoring" };
      const artifact = { contract_version: version, artifact_id: `artifact_late_${index}`, request_id: request.request_id, run_id: runId, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
      const encoder = new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          const emit = (event: Record<string, unknown>) => controller.enqueue(encoder.encode(`event: ${event.event}\ndata: ${JSON.stringify(event)}\n\n`));
          emit({ ...shell, event: "started", sequence: 0 });
          emit({ ...shell, event: "surface", sequence: 1, artifact });
          finishers.push(() => {
            emit({ ...shell, event: "completed", sequence: 2, artifact });
            controller.close();
          });
          (window as any).__finishLateCompare = () => finishers.forEach((finish) => finish());
        },
      }), { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    };
  }, { source, version: CONTRACT_VERSION });
  const usageAttempts = new Map<string, number>();
  await page.route("**/api/service/widget-generations/*/usage", (route) => {
    const runId = route.request().url().split("/").at(-2)!;
    const attempt = (usageAttempts.get(runId) ?? 0) + 1;
    usageAttempts.set(runId, attempt);
    return attempt === 1
      ? route.fulfill({ status: 409, json: { error: { code: "run_active" } } })
      : route.fulfill({ json: { provider: "test", model: runId, input_tokens: 1, output_tokens: 1, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0.001 } });
  });

  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Compare selected models", exact: true }).click();
  await expect(page.getByText("Run ID: run_late_0", { exact: true })).toBeVisible();
  await expect(page.getByText("Run ID: run_late_1", { exact: true })).toBeVisible();
  await page.locator(".chat-composer").getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByText("The generation was cancelled.", { exact: true })).toHaveCount(2);
  await expect(page.locator(".a2ui-surface")).toHaveCount(0);
  await expect(page.getByText("The server terminal state is unknown.", { exact: true })).toHaveCount(2);
  expect(usageAttempts.size).toBe(0);
  const left = page.locator("article").filter({ has: page.getByText("test/widget-default", { exact: true }) });
  await left.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(left.getByText("Usage unavailable. Retry after the run may have finished.", { exact: true })).toBeVisible();
  await left.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(left.locator(".service-usage")).toContainText("run_late_0");

  await page.evaluate(() => (window as any).__finishLateCompare());
  await page.waitForTimeout(100);
  await expect(page.getByText("The generation was cancelled.", { exact: true })).toHaveCount(2);
  await expect(page.locator(".a2ui-surface")).toHaveCount(0);
});

test("comparison EOF keeps server terminal state unknown and does not auto-read usage", async ({ page }) => {
  let column = 0;
  const source = widgetCatalog.entries[0].artifact;
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    const index = column++;
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: `run_eof_${index}`, stage: "authoring" };
    if (index === 0) {
      await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "failed", sequence: 1, error: { code: "provider", message: "Left ended formally.", retryable: true, details: [] } }]);
    } else {
      const partial = { contract_version: CONTRACT_VERSION, artifact_id: "artifact_eof_partial", request_id: body.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
      await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "surface", sequence: 1, artifact: partial }]);
    }
  });
  const usageRuns: string[] = [];
  await page.route("**/api/service/widget-generations/*/usage", (route) => {
    usageRuns.push(route.request().url().split("/").at(-2)!);
    return route.fulfill({ json: { provider: "test", model: "usage", input_tokens: 1, output_tokens: 1, reasoning_tokens: null, model_calls: 1, estimated_cost_usd: 0 } });
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await page.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Compare selected models", exact: true }).click();
  await expect(page.getByText("The server terminal state is unknown.", { exact: true })).toBeVisible();
  await expect(page.getByText("At least one comparison request ended locally before a server terminal event arrived.", { exact: true })).toBeVisible();
  await expect(page.locator(".a2ui-surface")).toHaveCount(0);
  await expect.poll(() => usageRuns).toEqual(["run_eof_0"]);
  await mkdir(shots, { recursive: true });
  await page.screenshot({ path: `${shots}/review-widget-partial-eof-unknown.png` });
  const unknown = page.locator("article").filter({ has: page.getByText("run_eof_1", { exact: false }) });
  await unknown.getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(() => usageRuns.sort()).toEqual(["run_eof_0", "run_eof_1"]);
});

for (const width of [320, 390, 680, 901, 1440]) {
  test(`an unreadable model list has one readable blocking note that opens its settings and retry at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    // The composer gives the reason once, wrapping it on a phone. The note opens Run settings
    // directly, where the endpoint and retry stay available.
    // Stay failed until the test asks for a retry: the page may read the catalog more than once.
    let failing = true;
    let reads = 0;
    await page.route("**/api/service/models", (route) => {
      reads += 1;
      return failing
        ? route.fulfill({ status: 503, headers: { ...cors, "Content-Type": "text/plain" }, body: "unavailable" })
        : route.fulfill({ json: serviceCatalog });
    });
    await page.goto("/playground/flow/chat-widget");
    await openWidgetPreset(page);
    const input = page.locator(".chat-composer").getByRole("textbox");
    const question = await input.inputValue();
    const result = page.locator(".chat-widget-host").getByText(widgetCatalog.entries[0].presentation.data.title, { exact: true });
    await expect(result).toBeVisible();
    const note = page.locator(".chat-composer .run-settings-note");
    await expect(note).toHaveText("Generation service is not ready. Details are in Options.");
    await expect(note).toHaveCount(1);
    await expect(page.getByText(/while reading models/)).toHaveCount(0);
    await expect(page.locator(".chat-composer .composer-model-note")).toHaveCount(0);
    await expect(page.locator(".chat-composer").getByRole("combobox")).toHaveCount(0);
    await expect(page.locator(".chat-composer").getByRole("button", { name: "Options", exact: true })).toHaveAttribute("data-attention", "true");
    const openSettings = note.getByRole("button");
    const text = openSettings.locator("span");
    if (width === 320) expect((await text.boundingBox())!.height).toBeGreaterThan(20);
    expect(await text.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await openSettings.click();
    const sheet = page.getByRole(width <= 1200 ? "dialog" : "complementary", { name: "Options", exact: true });
    await expect(sheet.getByRole("tab", { name: "Run", exact: true })).toHaveAttribute("aria-selected", "true");
    await sheet.getByRole("tab", { name: "Materials", exact: true }).click();
    await sheet.getByRole("button", { name: "Close options", exact: true }).click();
    await expect(openSettings).toBeFocused();
    await expect(openSettings).toBeInViewport();
    await openSettings.click();
    await expect(sheet.getByRole("tab", { name: "Run", exact: true })).toHaveAttribute("aria-selected", "true");
    const problem = page.locator(".run-settings").getByRole("alert");
    await expect(problem).toContainText("Generation service is not ready");
    await expect(problem).toContainText("HTTP 503 · /api/service/models");

    failing = false;
    const readsBeforeRetry = reads;
    await problem.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.locator(".run-settings").getByRole("alert")).toHaveCount(0);
    await expect(note).toBeEmpty();
    await expect(sheet.getByRole("button", { name: "Close options", exact: true })).toBeVisible();
    await sheet.getByRole("button", { name: "Close options", exact: true }).click();
    await expect(page.locator(".chat-composer").getByRole("button", { name: "Options", exact: true })).toBeFocused();
    await expect(input).toBeInViewport();
    await expect(input).toHaveValue(question);
    await expect(result).toBeVisible();
    await expect(page.locator(".chat-composer").getByRole("combobox", { name: "Widget model" })).toHaveText("widget-default");
    expect(reads).toBeGreaterThan(readsBeforeRetry);
  });
}

test("a deployment without models says so and offers no retry", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("**/api/service/models", (route) => route.fulfill({
    json: { engine: "live", models: [], defaults: { widget: null, report: null } },
  }));
  await page.goto("/playground/flow/chat-widget");
  const note = page.locator(".chat-composer .run-settings-note");
  await expect(note).toHaveText("No models configured. Details are in Options.");
  await expect(page.locator(".chat-composer .composer-model-note")).toHaveCount(0);
  await expect(page.locator(".chat-composer").getByRole("combobox")).toHaveCount(0);
  const openSettings = note.getByRole("button");
  await openSettings.click();
  const problem = page.locator(".run-settings").getByRole("alert");
  await expect(problem).toContainText("needs one configured");
  await expect(problem.getByRole("button", { name: "Retry", exact: true })).toHaveCount(0);
  await page.getByRole("dialog", { name: "Options", exact: true }).getByRole("button", { name: "Close options", exact: true }).click();
  await expect(openSettings).toBeFocused();
});

test("while a Widget run goes, Run turns into Stop in the same place, and Stop cancels and keeps focus", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  // A stream that starts and then waits; aborting it is recorded.
  await page.addInitScript(({ source, version }) => {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      if (!String(input).includes("/api/service/widget-generations/stream")) return original(input, init);
      const request = JSON.parse(String(init?.body));
      const shell = { contract_version: version, request_id: request.request_id, run_id: "run_widget_stop", stage: "authoring" };
      const artifact = { contract_version: version, artifact_id: "artifact_widget_stop", request_id: request.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
      const encoder = new TextEncoder();
      let stream: ReadableStreamDefaultController<Uint8Array>;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          stream = controller;
          controller.enqueue(encoder.encode(`event: started\ndata: ${JSON.stringify({ ...shell, event: "started", sequence: 0 })}\n\n`));
          controller.enqueue(encoder.encode(`event: surface\ndata: ${JSON.stringify({ ...shell, event: "surface", sequence: 1, artifact })}\n\n`));
        },
      });
      init?.signal?.addEventListener("abort", () => {
        (window as any).__widgetStopAborted = true;
        stream.error(new DOMException("Aborted", "AbortError"));
      }, { once: true });
      return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    };
  }, { source, version: CONTRACT_VERSION });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const composer = page.locator(".chat-composer");
  const run = composer.getByRole("button", { name: "Run", exact: true });
  const runBox = (await run.boundingBox())!;
  await run.click();
  const stop = composer.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeVisible();
  await expect(stop).toBeEnabled();
  await expect(stop).toBeFocused();
  // Same place and size as Run; no separate Cancel; the model cannot change while the run goes.
  const stopBox = (await stop.boundingBox())!;
  for (const key of ["x", "y", "width", "height"] as const) expect(stopBox[key]).toBeCloseTo(runBox[key], 0);
  await expect(run).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  await expect(composer.getByRole("combobox", { name: "Widget model", exact: true })).toBeDisabled();
  // The keyboard works on it: Enter on the focused Stop cancels.
  await page.keyboard.press("Enter");
  await expect.poll(() => page.evaluate(() => Boolean((window as any).__widgetStopAborted))).toBe(true);
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toHaveCount(0);
  await expect(run).toBeVisible();
  await expect(run).toBeFocused();
  await expect(composer.getByRole("combobox", { name: "Widget model", exact: true })).toBeEnabled();
});

test("a press on Stop that lands just after the run ends does not start another run", async ({ page }) => {
  const source = widgetCatalog.entries[0].artifact;
  // Each stream starts and then waits until the test finishes it; the number of runs is recorded.
  await page.addInitScript(({ source, version }) => {
    const original = window.fetch.bind(window);
    (window as any).__widgetRuns = 0;
    window.fetch = (input, init) => {
      if (!String(input).includes("/api/service/widget-generations/stream")) return original(input, init);
      (window as any).__widgetRuns += 1;
      const request = JSON.parse(String(init?.body));
      const shell = { contract_version: version, request_id: request.request_id, run_id: `run_widget_${(window as any).__widgetRuns}`, stage: "complete" };
      const artifact = { contract_version: version, artifact_id: `artifact_widget_${(window as any).__widgetRuns}`, request_id: request.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`event: started\ndata: ${JSON.stringify({ ...shell, event: "started", sequence: 0 })}\n\n`));
          (window as any).__finishWidgetRun = () => {
            controller.enqueue(encoder.encode(`event: completed\ndata: ${JSON.stringify({ ...shell, event: "completed", sequence: 1, artifact })}\n\n`));
            controller.close();
          };
        },
      });
      return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
    };
  }, { source, version: CONTRACT_VERSION });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const composer = page.locator(".chat-composer");
  const run = composer.getByRole("button", { name: "Run", exact: true });
  await run.click();
  const stop = composer.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeVisible();
  // The reader presses Stop; the run finishes before the button is released, so it is Run again.
  const box = (await stop.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.evaluate(() => (window as any).__finishWidgetRun());
  await expect(run).toBeVisible();
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => (window as any).__widgetRuns)).toBe(1);
  // A click that starts on Run still runs.
  await run.click();
  await expect.poll(() => page.evaluate(() => (window as any).__widgetRuns)).toBe(2);
});

for (const key of ["Enter", " "] as const) {
  test(`holding ${key === " " ? "Space" : "Enter"} on Stop past the end of the run does not start another run`, async ({ page }) => {
    const source = widgetCatalog.entries[0].artifact;
    // Each stream starts and then waits until the test finishes it; the number of runs is recorded.
    await page.addInitScript(({ source, version }) => {
      const original = window.fetch.bind(window);
      (window as any).__widgetRuns = 0;
      window.fetch = (input, init) => {
        if (!String(input).includes("/api/service/widget-generations/stream")) return original(input, init);
        (window as any).__widgetRuns += 1;
        const request = JSON.parse(String(init?.body));
        const shell = { contract_version: version, request_id: request.request_id, run_id: `run_widget_${(window as any).__widgetRuns}`, stage: "complete" };
        const artifact = { contract_version: version, artifact_id: `artifact_widget_${(window as any).__widgetRuns}`, request_id: request.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
        const encoder = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`event: started\ndata: ${JSON.stringify({ ...shell, event: "started", sequence: 0 })}\n\n`));
            (window as any).__finishWidgetRun = () => {
              controller.enqueue(encoder.encode(`event: completed\ndata: ${JSON.stringify({ ...shell, event: "completed", sequence: 1, artifact })}\n\n`));
              controller.close();
            };
          },
        });
        return Promise.resolve(new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
      };
    }, { source, version: CONTRACT_VERSION });
    await page.goto("/playground/flow/chat-widget");
    await openWidgetPreset(page);
    const composer = page.locator(".chat-composer");
    const run = composer.getByRole("button", { name: "Run", exact: true });
    await run.click();
    const stop = composer.getByRole("button", { name: "Stop", exact: true });
    await expect(stop).toBeFocused();
    // Press the key on Stop and hold it: the run ends while the key repeats, then it is released.
    await page.keyboard.down(key);
    await page.evaluate(() => (window as any).__finishWidgetRun?.());
    await expect(run).toBeVisible();
    await page.keyboard.down(key);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => (window as any).__widgetRuns)).toBe(1);
    // A new press on Run still runs.
    await expect(run).toBeFocused();
    await page.keyboard.press(key);
    await expect.poll(() => page.evaluate(() => (window as any).__widgetRuns)).toBe(2);
  });
}

test("Widget compare mode hides the model chip and the next send compares the Left and Right models again", async ({ page }) => {
  const catalog = { ...serviceCatalog, models: [...serviceCatalog.models, { id: "test/third-model", provider: "test", model: "third-model" }] };
  await page.route("**/api/service/models", (route) => route.fulfill({ json: catalog }));
  const source = widgetCatalog.entries[0].artifact;
  const sent: Record<string, any>[] = [];
  await page.route("**/api/service/widget-generations/*/usage", (route) => route.fulfill({ json: { provider: null, model: null, input_tokens: 0, output_tokens: 0, reasoning_tokens: null, model_calls: 0, estimated_cost_usd: 0 } }));
  await page.route("**/api/service/widget-generations/stream", async (route) => {
    const body = route.request().postDataJSON();
    sent.push(body);
    const shell = { contract_version: CONTRACT_VERSION, request_id: body.request_id, run_id: `run_compare_mode_${sent.length}`, stage: "complete" };
    const artifact = { contract_version: CONTRACT_VERSION, artifact_id: `artifact_compare_mode_${sent.length}`, request_id: body.request_id, run_id: shell.run_id, surface_id: source.messages[0].createSurface.surfaceId, revision: 0, protocol: source.protocol, catalog: source.catalog, messages: source.messages, source: { id: "littlepress", version: "test" } };
    await fulfillSse(route, [{ ...shell, event: "started", sequence: 0 }, { ...shell, event: "completed", sequence: 1, artifact }]);
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const composer = page.locator(".chat-composer");
  const chip = composer.getByRole("combobox", { name: "Widget model", exact: true });
  // A single-model choice that neither compared model uses.
  await chooseOption(page, chip, modelOption("test/third-model"));
  await expect(chip).toHaveText("third-model");
  await composer.getByRole("button", { name: "Options", exact: true }).click();
  await page.getByRole("button", { name: "Compare selected models", exact: true }).click();
  await expect.poll(() => sent.length).toBe(2);
  await expect(page.locator(".a2ui-surface")).toHaveCount(2);
  // While the comparison is on screen the Left and Right models decide, so the chip is gone.
  await expect(chip).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "Left model", exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Right model", exact: true })).toBeVisible();
  // Send compares again with the same two models; the hidden single choice is not read.
  await composer.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => sent.length).toBe(4);
  expect(sent.map((body) => body.model)).toEqual(["test/widget-default", "test/other-model", "test/widget-default", "test/other-model"]);
  await expect(chip).toHaveCount(0);
  // A new question leaves the comparison: the chip is back with the earlier choice, and Run uses it.
  await composer.getByRole("textbox").fill("Is my flight to Lisbon on time?");
  await expect(chip).toHaveText("third-model");
  await composer.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => sent.length).toBe(5);
  expect(sent[4].model).toBe("test/third-model");
});

for (const kind of ["widget", "report"] as const) {
  test(`a long model name ends in an ellipsis and the ${kind} composer row fits at 390 px`, async ({ page }) => {
    const longId = "vertex/gemini-3.8-flash-thinking-experimental-preview";
    await page.route("**/api/service/models", (route) => route.fulfill({ json: {
      engine: "live",
      models: [{ id: longId, provider: "vertex", model: "gemini-3.8-flash-thinking-experimental-preview" }, ...serviceCatalog.models],
      defaults: { widget: longId, report: longId },
    } }));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(kind === "widget" ? "/playground/flow/chat-widget" : "/playground/flow/report");
    const row = page.locator(kind === "widget" ? ".chat-composer .composer-row" : ".report-composer .composer-row");
    const chip = row.getByRole("combobox", { name: kind === "widget" ? "Widget model" : "Report model", exact: true });
    await expect(chip).toHaveText("gemini-3.8-flash-thinking-experimental-preview");
    await expect(chip).toHaveAttribute("title", longId);
    // The name is cut off with an ellipsis instead of pushing send out of the row.
    const name = chip.locator("span.truncate");
    expect(await name.evaluate((element) => getComputedStyle(element).textOverflow)).toBe("ellipsis");
    expect(await name.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    const send = (await row.getByRole("button", { name: kind === "widget" ? "Run" : "Generate", exact: true }).boundingBox())!;
    const chipBox = (await chip.boundingBox())!;
    const rowBox = (await row.boundingBox())!;
    expect(chipBox.x + chipBox.width).toBeLessThan(send.x);
    expect(send.x + send.width).toBeLessThanOrEqual(rowBox.x + rowBox.width);
    expect(Math.abs((chipBox.y + chipBox.height / 2) - (send.y + send.height / 2))).toBeLessThanOrEqual(1);
    expect(await row.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    // The list still opens, with the short names and full IDs, inside the window.
    await chip.click();
    const list = page.getByRole("listbox");
    await expect(list.getByRole("option")).toHaveCount(3);
    const listBox = (await list.boundingBox())!;
    expect(listBox.x).toBeGreaterThanOrEqual(0);
    expect(listBox.x + listBox.width).toBeLessThanOrEqual(390);
    await page.keyboard.press("Escape");
    await expect(list).toHaveCount(0);
    await expect(chip).toBeFocused();
  });
}

test("while the model list is read the chip is a quiet placeholder and nothing can be sent", async ({ page }) => {
  let release!: () => void;
  const listed = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/service/models", async (route) => {
    await listed;
    await route.fulfill({ json: serviceCatalog });
  });
  await page.goto("/playground/flow/report");
  const composer = page.locator(".report-composer");
  await expect(composer.locator(".composer-model-note")).toHaveText("Reading models…");
  await expect(composer.getByRole("combobox")).toHaveCount(0);
  await composer.getByRole("textbox", { name: "Question", exact: true }).fill("How did our regions sell this week?");
  await expect(composer.getByRole("button", { name: "Generate", exact: true })).toBeDisabled();
  // Reading is not a problem to explain.
  await expect(page.locator(".report-composer-dock .run-settings-note")).toBeEmpty();
  release();
  await expect(composer.getByRole("combobox", { name: "Report model", exact: true })).toHaveText("widget-default");
  await expect(composer.locator(".composer-model-note")).toHaveCount(0);
  await expect(composer.getByRole("button", { name: "Generate", exact: true })).toBeEnabled();
});
