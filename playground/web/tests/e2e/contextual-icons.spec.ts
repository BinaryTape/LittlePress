import { CONTRACT_VERSION } from "@littlepress/ui-foundation-contracts/contracts";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test, type Page } from "@playwright/test";

const testDirectory = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDirectory, "../../../..");
const screenshotRoot = resolve(repoRoot, "build/screenshots/contextual-icons-v2");
mkdirSync(screenshotRoot, { recursive: true });

type PublicEntry = {
  id: string;
  scenarioId: string;
  title: string;
  userMessage: string;
  createdAt: string;
  providerId: string;
  model: string | null;
  footprint: string;
  styleRef: string;
  presentation: Record<string, unknown>;
  artifact: {
    contract_version: string;
    artifact_id: string;
    request_id: string;
    run_id: string;
    surface_id: string;
    revision: number;
    protocol: Record<string, unknown>;
    catalog: { id: string; version: string };
    messages: Array<{
      createSurface: {
        surfaceId: string;
        components: Array<Record<string, unknown>>;
        dataModel: { data: Record<string, unknown> };
      };
    }>;
    source: { id: string; version: string };
  };
  timing: { observedTotalMs: number | null };
};

const committedCatalog = JSON.parse(
  await readFile(resolve(repoRoot, "playground/web/public/presets/chat-widget/catalog.json"), "utf8"),
) as { version: 1; providerId: string; model: string; generatedAt: string; scenarios: Array<{ id: string; title: string; request: { data: { title: string } } }>; entries: PublicEntry[] };

const scenarioIds = new Set(["restaurant-booking", "flight-status", "medical-appointment", "package-tracking"]);
const scenarios = committedCatalog.scenarios.filter((scenario) => scenarioIds.has(scenario.id));

function publicEntry(entry: PublicEntry): PublicEntry {
  const source = entry.artifact;
  const surfaceId = source.messages[0].createSurface.surfaceId;
  return {
    id: entry.id,
    scenarioId: entry.scenarioId,
    title: entry.title,
    userMessage: entry.userMessage,
    createdAt: entry.createdAt,
    providerId: "deterministic",
    model: null,
    footprint: entry.footprint,
    styleRef: entry.styleRef,
    presentation: entry.presentation,
    artifact: {
      contract_version: CONTRACT_VERSION,
      artifact_id: `artifact_contextual_${entry.scenarioId}`,
      request_id: `request_contextual_${entry.scenarioId}`,
      run_id: `run_contextual_${entry.scenarioId}`,
      surface_id: surfaceId,
      revision: 0,
      protocol: source.protocol,
      catalog: source.catalog,
      messages: source.messages,
      source: { id: "littlepress", version: "test" },
    },
    timing: { observedTotalMs: entry.timing.observedTotalMs },
  };
}

const publicEntries = committedCatalog.entries
  .filter((entry) => scenarioIds.has(entry.scenarioId))
  .map(publicEntry);

function publicCatalog(entries = publicEntries) {
  return {
    version: 1,
    providerId: "deterministic",
    model: committedCatalog.model,
    generatedAt: committedCatalog.generatedAt,
    scenarios,
    entries,
  };
}

async function mockCatalog(page: Page, entries = publicEntries) {
  await page.route("**/presets/chat-widget/catalog.json", (route) =>
    route.fulfill({ json: publicCatalog(entries) }));
  await page.route("**/api/service/models", (route) => route.fulfill({
    json: { engine: "offline", models: [], defaults: { widget: null, report: null } },
  }));
}

function flightEntryWithIconCompatibilityCases() {
  const entry = structuredClone(publicEntries.find((candidate) => candidate.scenarioId === "flight-status")!);
  const surface = entry.artifact.messages[0].createSurface;
  const column = surface.components.find((component) => component.id === "column_01");
  if (!column || !Array.isArray(column.children)) throw new Error("Flight fixture is missing its root column.");
  column.children.push("icon_valid_meaningful", "icon_unknown_meaningful", "icon_unknown_decorative");
  surface.components.push(
    { id: "icon_valid_meaningful", component: "LPIcon_Default", name: "hospital", label: "Clinic", decorative: false, fallback: { strategy: "hide" } },
    { id: "icon_unknown_meaningful", component: "LPIcon_Default", name: "future-medical-symbol", label: "Medical provider", decorative: false, fallback: { strategy: "hide" } },
    { id: "icon_unknown_decorative", component: "LPIcon_Default", name: "future-decoration", decorative: true, fallback: { strategy: "hide" } },
  );
  return entry;
}

function flightEntryWithButtonIconCases() {
  const entry = structuredClone(publicEntries.find((candidate) => candidate.scenarioId === "flight-status")!);
  const surface = entry.artifact.messages[0].createSurface;
  const column = surface.components.find((component) => component.id === "column_01");
  const sourceButton = surface.components.find(
    (component) => component.component === "LPButton_Default" && component.tapAction,
  );
  if (!column || !Array.isArray(column.children) || !sourceButton?.tapAction) {
    throw new Error("Flight fixture is missing its root column or action.");
  }
  surface.dataModel.data.bound_button_icon = "calendar";
  column.children.push("button_icon_ink", "button_icon_accent", "button_icon_ghost", "button_icon_danger", "button_icon_bound");
  surface.components.push(
    { id: "button_icon_ink", component: "LPButton_Default", label: "Ink icon", intent: "ink", leadingIcon: "ticket", tapAction: sourceButton.tapAction, fallback: { strategy: "hide" } },
    { id: "button_icon_accent", component: "LPButton_Default", label: "Accent icon", intent: "accent", leadingIcon: "save", tapAction: sourceButton.tapAction, fallback: { strategy: "hide" } },
    { id: "button_icon_ghost", component: "LPButton_Default", label: "Ghost icon", intent: "ghost", trailingIcon: "external-link", tapAction: sourceButton.tapAction, fallback: { strategy: "hide" } },
    { id: "button_icon_danger", component: "LPButton_Default", label: "Danger icon", intent: "danger", leadingIcon: "triangle-alert", tapAction: sourceButton.tapAction, fallback: { strategy: "hide" } },
    { id: "button_icon_bound", component: "LPButton_Default", label: "Bound icon", intent: "accent", leadingIcon: { path: "/data/bound_button_icon" }, tapAction: sourceButton.tapAction, fallback: { strategy: "hide" } },
  );
  return entry;
}

const expectedIcons: Record<string, string> = {
  "flight-status": "clock",
  "medical-appointment": "hospital",
};

test("public contextual-icon artifacts render across all host footprints without generation", async ({ page }) => {
  await mockCatalog(page);
  let generationRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") generationRequests += 1;
  });
  await page.setViewportSize({ width: 1600, height: 1200 });
  await page.goto("/playground/flow/chat-widget");

  for (const scenario of scenarios) {
    await page.getByRole("button", { name: scenario.title, exact: true }).click();
    for (const [footprint, label] of [["narrow", "Narrow"], ["medium", "Medium"], ["wide", "Wide"]] as const) {
      await page.getByRole("button", { name: "Options", exact: true }).click();
      await page.getByRole("tab", { name: "Run", exact: true }).click();
      await page.getByRole("group", { name: "Widget footprint" }).getByRole("button", { name: label, exact: true }).click();
      await page.getByRole("button", { name: "Options", exact: true }).click();
      const host = page.locator(".chat-widget-host");
      await expect(host.getByText(scenario.request.data.title, { exact: true }).first()).toBeVisible();
      const expectedIcon = expectedIcons[scenario.id];
      if (expectedIcon) await expect(host.locator(`[data-icon="${expectedIcon}"]`).first()).toBeVisible();
      await host.screenshot({ path: resolve(screenshotRoot, `${scenario.id}-${footprint}.png`), animations: "disabled" });
    }
  }
  expect(generationRequests).toBe(0);
});

test("standalone and adjacent icons keep their accessibility contract", async ({ page }) => {
  await mockCatalog(page);
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: "Flight status", exact: true }).click();
  const surface = page.locator(".a2ui-surface");
  await expect(surface.locator('[data-icon="clock"] svg')).toHaveAttribute("aria-hidden", "true");
  await expect(surface.locator("[data-icon-fallback=true]")).toHaveCount(0);
});

test("standalone icons expose labels and unknown icons fail safely", async ({ page }) => {
  const replacement = flightEntryWithIconCompatibilityCases();
  await mockCatalog(page, publicEntries.map((entry) => entry.scenarioId === replacement.scenarioId ? replacement : entry));
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: "Flight status", exact: true }).click();
  const surface = page.locator(".a2ui-surface");
  await expect(surface.locator('[data-icon="hospital"]')).toHaveAttribute("role", "img");
  await expect(surface.locator('[data-icon="hospital"]')).toHaveAttribute("aria-label", "Clinic");
  await expect(surface.locator("[data-icon-fallback=true]")).toHaveText("Medical provider");
  await expect(surface.getByText("future-decoration", { exact: true })).toHaveCount(0);
});

test("button icons inherit every button intent color and resolve data bindings", async ({ page }) => {
  const replacement = flightEntryWithButtonIconCases();
  await mockCatalog(page, publicEntries.map((entry) => entry.scenarioId === replacement.scenarioId ? replacement : entry));
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: "Flight status", exact: true }).click();
  const surface = page.locator(".a2ui-surface");
  for (const label of ["Ink icon", "Accent icon", "Ghost icon", "Danger icon", "Bound icon"]) {
    const button = surface.getByRole("button", { name: label, exact: true });
    const colors = await button.evaluate((element) => {
      const icon = element.querySelector<HTMLElement>(".lp-icon-slot");
      if (!icon) throw new Error(`Missing icon in ${element.textContent ?? "button"}`);
      return { button: getComputedStyle(element).color, icon: getComputedStyle(icon).color };
    });
    expect(colors.icon, `${label} icon should inherit its button foreground`).toBe(colors.button);
  }
  await expect(surface.getByRole("button", { name: "Bound icon", exact: true }).locator('[data-icon="calendar"]')).toBeVisible();
  await surface.screenshot({ path: resolve(screenshotRoot, "button-icon-color-contract.png"), animations: "disabled" });
});
