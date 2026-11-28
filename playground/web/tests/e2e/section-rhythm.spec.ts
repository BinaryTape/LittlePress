/**
 * Section rhythm: a self-contained data block that is not the first child of a
 * vertical stack at the default rhythm gets extra space above it, so a report reads
 * as sections instead of one column. The rule lives in the private Atlas renderer
 * (ui-foundation/surface/typescript/packages/renderer-web/src/styles/semantic-primitives.css) and the amount comes from
 * the per-pack `--block-gap` token.
 *
 * A heading that opens a new section gets more space again, so a section boundary
 * always separates more strongly than a chart or table inside a section. That rule is
 * Foundation's (surface/.../renderer-web/src/styles/renderer.css); Atlas sets
 * its total, `--lp-section-gap`, to the pack's `--block-gap` plus 8px.
 *
 * One purpose-built surface carries every case the rule has to get right, served as
 * a baked preset so the page needs no service. Distances are measured in the real
 * browser, because the rule is CSS: nothing here would notice a broken selector.
 */
import { expect, test, type Page, type Route } from "@playwright/test";
import { openWidgetPreset } from "./openPreset";

/** Neutral's stack gap (data-gap="md"), its --block-gap token and --block-gap + 8. */
const STACK_GAP = 16;
const BLOCK_GAP = 28;
const SECTION_GAP = 36;

const metrics = [
  { id: "m-a", label: "Spend", value: "$18,420" },
  { id: "m-b", label: "Signups", value: "1,204" },
];

function strip(id: string) {
  return { id, component: "MetricStrip_MetricRow", items: { path: "/data/metrics" } };
}

function text(id: string, role: string, value: string) {
  return { id, component: "LPText_Default", role, text: value };
}

function stack(id: string, axis: string, gap: string, children: string[]) {
  return {
    id,
    component: "LPStack_Default",
    axis,
    gap,
    align: axis === "horizontal" ? "center" : "stretch",
    justify: "start",
    wrap: false,
    children,
  };
}

const components: Array<Record<string, unknown>> = [
  // The default rhythm: text stays tight, blocks get air, a trailing caption stays
  // with the block above it.
  stack("root", "vertical", "md", [
    "title", "body", "blockOne", "blockTwo", "caption", "sideBySide", "tightGroup", "looseGroup", "nested",
    "sectionBlock", "sectionCaption", "section", "kicker", "kickedHeading",
  ]),
  text("title", "title", "Marketing daily"),
  text("body", "body", "Spend held flat while signups rose."),
  strip("blockOne"),
  strip("blockTwo"),
  text("caption", "caption", "Week to date"),
  // A horizontal row is not vertical flow: its children keep the row gap.
  stack("sideBySide", "horizontal", "sm", ["rowBlockOne", "rowBlockTwo"]),
  strip("rowBlockOne"),
  strip("rowBlockTwo"),
  // The author tightened this group, so it keeps exactly what it asked for.
  stack("tightGroup", "vertical", "xs", ["tightText", "tightBlock"]),
  text("tightText", "body", "A tight group."),
  strip("tightBlock"),
  // The author loosened this one; `loose` must not double up with the rhythm.
  stack("looseGroup", "vertical", "lg", ["looseText", "looseBlock"]),
  text("looseText", "body", "A loose group."),
  strip("looseBlock"),
  // A block that opens a nested stack is never pushed down.
  stack("nested", "vertical", "md", ["nestedFirst", "nestedSecond"]),
  strip("nestedFirst"),
  strip("nestedSecond"),
  // A block and its caption, then a new section: a column that opens with its heading,
  // the way a report writes each section.
  strip("sectionBlock"),
  text("sectionCaption", "caption", "Month to date"),
  stack("section", "vertical", "md", ["sectionHeading", "sectionBody"]),
  text("sectionHeading", "title", "Limits"),
  text("sectionBody", "body", "Mock figures only."),
  // A heading under its kicker stays with the kicker.
  { id: "kicker", component: "LPKicker_Default", text: "Next" },
  text("kickedHeading", "title", "Items to check"),
];

const artifact = {
  contract_version: "1.0",
  artifact_id: "artifact.section-rhythm.test",
  request_id: "req.section-rhythm.test",
  run_id: "run.section-rhythm.test",
  surface_id: "widget.section-rhythm.test",
  revision: 0,
  protocol: {
    version: "v1.0",
    schema: "agent_to_renderer",
    schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
    media_type: "application/a2ui+json",
  },
  catalog: {
    id: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
    version: "1.0.0",
  },
  messages: [
    {
      version: "v1.0",
      createSurface: {
        surfaceId: "widget.section-rhythm.test",
        catalogId: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        sendDataModel: true,
        metadata: {
          extensions: {
            littlepress: {
              surfaceTitle: "Marketing daily",
              surfaceType: "chat_widget",
              language: "en",
              mode: "light",
              flowModel: "widget",
              pageFormatPreset: "widget_medium",
              footprint: "medium",
              widgetState: "success",
              frame: "card",
            },
          },
        },
        components,
        dataModel: { data: { metrics }, runtimeState: { widgetState: "success" }, meta: {} },
      },
    },
  ],
  source: { id: "littlepress.playground.snapshot", version: "1" },
};

const request = {
  project_id: "playground",
  question: "Show the marketing daily.",
  answer: null,
  data: { metrics },
  instructions: null,
  allowed_actions: [],
  required_actions: [],
  footprint: "medium",
  state: "success",
  style_ref: "neutral",
  locale: "en",
  benchmark_id: "section-rhythm",
};

const catalog = {
  version: 1,
  providerId: "deterministic",
  model: "widget-recipes-v0",
  generatedAt: "2026-09-21T00:00:00.000Z",
  scenarios: [
    {
      id: "section-rhythm",
      title: "Section rhythm",
      category: "summary",
      description: request.question,
      prompt: "Show the marketing daily.",
      request,
    },
  ],
  entries: [
    {
      id: "baked-section-rhythm",
      scenarioId: "section-rhythm",
      title: "Section rhythm",
      userMessage: "Show the marketing daily.",
      createdAt: "2026-09-21T00:00:00.000Z",
      footprint: "medium",
      styleRef: "neutral",
      providerId: "deterministic",
      model: "widget-recipes-v0",
      presentation: request,
      artifact,
      timing: { observedTotalMs: 3 },
    },
  ],
};

/** Vertical distance between two rendered nodes, and the later one's own top margin. */
async function spacing(page: Page, from: string, to: string) {
  return page.evaluate(([firstText, secondText]) => {
    const find = (needle: string) =>
      [...document.querySelector(".chat-widget-host .lp-preview-host")!.shadowRoot!.querySelectorAll<HTMLElement>("*")].find(
        (node) => node.dataset.lpTestId === needle,
      );
    const first = find(firstText);
    const second = find(secondText);
    if (!first || !second) throw new Error(`missing node: ${firstText} / ${secondText}`);
    return {
      gap: Math.round((second.getBoundingClientRect().top - first.getBoundingClientRect().bottom) * 10) / 10,
      marginTop: getComputedStyle(second).marginTop,
    };
  }, [from, to]);
}

/** Tag every component root with its A2UI id, so the measurements name real nodes. */
async function tagNodes(page: Page) {
  await page.evaluate(() => {
    // The card renders inside the preview's shadow root.
    const host = document.querySelector(".chat-widget-host .lp-preview-host")?.shadowRoot;
    if (!host) throw new Error("no widget preview");
    const stacks = [...host.querySelectorAll<HTMLElement>(".lp-stack")];
    const label = (node: HTMLElement, id: string) => {
      node.dataset.lpTestId = id;
    };
    // The surface renders in document order: the root stack first, then the nested
    // ones in the order they appear as children.
    const [root, sideBySide, tightGroup, looseGroup, nested, section] = stacks;
    label(root, "root");
    label(sideBySide, "sideBySide");
    label(tightGroup, "tightGroup");
    label(looseGroup, "looseGroup");
    label(nested, "nested");
    label(section, "section");
    const children = (stack: HTMLElement, ids: string[]) =>
      [...stack.children].forEach((child, index) => {
        if (ids[index]) label(child as HTMLElement, ids[index]);
      });
    children(root, [
      "title", "body", "blockOne", "blockTwo", "caption", "sideBySide", "tightGroup", "looseGroup", "nested",
      "sectionBlock", "sectionCaption", "section", "kicker", "kickedHeading",
    ]);
    children(sideBySide, ["rowBlockOne", "rowBlockTwo"]);
    children(tightGroup, ["tightText", "tightBlock"]);
    children(looseGroup, ["looseText", "looseBlock"]);
    children(nested, ["nestedFirst", "nestedSecond"]);
    children(section, ["sectionHeading", "sectionBody"]);
  });
}

async function openSurface(page: Page, fixture = catalog, tag = true) {
  await page.route("**/presets/chat-widget/catalog.json", (route: Route) =>
    route.fulfill({ status: 200, headers: { "Content-Type": "application/json" }, body: JSON.stringify(fixture) }),
  );
  await page.route("**/api/**", (route: Route) => route.fulfill({ status: 503, body: "Unavailable" }));
  await page.goto("/playground?mode=chat");
  await openWidgetPreset(page, "Section rhythm");
  await expect(page.getByText("Marketing daily", { exact: true })).toBeVisible();
  if (tag) await tagNodes(page);
}

test("chips, icon rows and paragraph grids reflow in a narrow host", async ({ page }) => {
  const fixture = structuredClone(catalog);
  const nodes = fixture.entries[0].artifact.messages[0].createSurface.components;
  const longLabel = `REFERENCE_${"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".repeat(3)}`;
  const qualification = "Long qualification: confirm the same year, scope and source before using this result";
  const address = "Address: 123 Example Avenue, North District, Building Four, second floor";
  Object.assign(nodes.find((node) => node.id === "root")!, {
    children: ["title", "weightedRow", "qualificationRow", "longChip", "cjkChip", "address", "paragraphGrid", "compactGrid"],
  });
  nodes.push(
    stack("weightedRow", "horizontal", "sm", ["weight", "explanation"]),
    { id: "weight", component: "LPChip_Default", label: "Priority 20%–40%" },
    text("explanation", "body", "Compare the available choices and confirm their evidence before deciding."),
    // A badge that cannot shrink pushes the text beside it out of the row on a narrow host.
    stack("qualificationRow", "horizontal", "sm", ["qualification", "qualificationText"]),
    { id: "qualification", component: "LPChip_Default", label: qualification },
    text("qualificationText", "body", "Adjacent explanation remains readable beside the badge."),
    { id: "longChip", component: "LPChip_Default", label: longLabel, leadingIcon: "info" },
    { id: "cjkChip", component: "LPChip_Default", label: "请先核对同一年度的数据与适用条件，保留尚未确认的信息。".repeat(4) },
    { id: "address", component: "LPMetaRow_Default", text: address, leadingIcon: "map-pin" },
    { id: "paragraphGrid", component: "LPGrid_Default", columns: 2, minItemWidth: "medium", children: ["methodA", "methodB"] },
    { id: "methodA", component: "LPCard_Default", children: ["methodAStack"] },
    { id: "methodB", component: "LPCard_Default", children: ["methodBStack"] },
    stack("methodAStack", "vertical", "sm", ["formulaA"]),
    stack("methodBStack", "vertical", "sm", ["formulaB"]),
    text("formulaA", "body", "Method A: (12,000 + 4,000) ÷ (1 − 10% − 12%)."),
    text("formulaB", "body", "Method B: compare the same area and reporting period."),
    { id: "compactGrid", component: "LPGrid_Default", columns: 3, minItemWidth: "compact", children: ["n1", "n2", "n3"] },
    text("n1", "heading", "12"), text("n2", "heading", "24"), text("n3", "heading", "36"),
  );
  await openSurface(page, fixture, false);
  await page.setViewportSize({ width: 390, height: 844 });
  const host = page.locator(".chat-widget-host .lp-preview-host");
  await expect(host.locator(".lp-chip").nth(2)).toHaveText(longLabel);
  await expect(host.locator(".lp-meta-row")).toHaveText(address);
  const measured = await host.evaluate((element) => {
    const surface = element.shadowRoot!.querySelector<HTMLElement>(".a2ui-surface")!;
    const chip = surface.querySelector<HTMLElement>(".lp-chip")!;
    const label = chip.lastElementChild!;
    const next = chip.nextElementSibling!;
    const meta = surface.querySelector(".lp-meta-row")!;
    const [paragraphGrid, compactGrid] = surface.querySelectorAll(".lp-grid");
    return {
      chipRight: chip.getBoundingClientRect().right,
      labelRight: label.getBoundingClientRect().right,
      nextLeft: next.getBoundingClientRect().left,
      iconBottom: meta.firstElementChild!.getBoundingClientRect().bottom,
      addressTop: meta.lastElementChild!.getBoundingClientRect().top,
      paragraphColumns: getComputedStyle(paragraphGrid).gridTemplateColumns.split(" ").length,
      compactColumns: getComputedStyle(compactGrid).gridTemplateColumns.split(" ").length,
      overflowing: [...surface.querySelectorAll<HTMLElement>("*")].filter((node) =>
        node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1,
      ).map((node) => node.className),
    };
  });
  expect(measured.labelRight).toBeLessThanOrEqual(measured.chipRight + 1);
  expect(measured.chipRight).toBeLessThanOrEqual(measured.nextLeft + 1);
  expect(measured.addressTop).toBeLessThan(measured.iconBottom);
  expect(measured.paragraphColumns).toBe(1);
  expect(measured.compactColumns).toBe(3);
  expect(measured.overflowing).toEqual([]);

  // A paragraph card wrapped in an author stack still needs the readable measure.
  await page.setViewportSize({ width: 409, height: 844 });
  const wideColumns = await host.evaluate((element) => {
    const surface = element.shadowRoot!.querySelector<HTMLElement>(".a2ui-surface")!;
    const [paragraphGrid] = surface.querySelectorAll(".lp-grid");
    return getComputedStyle(paragraphGrid).gridTemplateColumns.split(" ").length;
  });
  expect(wideColumns, "at 409px two paragraph columns would be 160px wide").toBe(1);

  // A horizontal row must let the badge give way, not squeeze its neighbour to nothing.
  await page.setViewportSize({ width: 320, height: 844 });
  const row = await host.evaluate((element) => {
    const surface = element.shadowRoot!.querySelector<HTMLElement>(".a2ui-surface")!;
    const [qualificationChip] = [...surface.querySelectorAll<HTMLElement>(".lp-chip")]
      .filter((chip) => chip.textContent?.startsWith("Long qualification:"));
    const next = qualificationChip.nextElementSibling as HTMLElement;
    const bounds = qualificationChip.getBoundingClientRect();
    return {
      chipRight: bounds.right,
      nextLeft: next.getBoundingClientRect().left,
      nextWidth: next.getBoundingClientRect().width,
      overflowing: [...surface.querySelectorAll<HTMLElement>("*")].filter((node) =>
        node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 1,
      ).map((node) => node.className),
    };
  });
  expect(row.chipRight).toBeLessThanOrEqual(row.nextLeft + 1);
  expect(row.nextWidth, "text beside a long badge keeps a readable width").toBeGreaterThanOrEqual(80);
  expect(row.overflowing).toEqual([]);

  // Rectangular overflow checks miss text that overlaps a rounded corner.
  for (const enlargement of ["normal", "larger-text", "zoom"] as const) {
    const corners = await host.evaluate((element, mode) => {
      element.style.zoom = mode === "zoom" ? "2" : "1";
      const surface = element.shadowRoot!.querySelector<HTMLElement>(".a2ui-surface")!;
      return [...surface.querySelectorAll<HTMLElement>(".lp-chip")].map((chip) => {
        chip.style.fontSize = mode === "larger-text" ? "24px" : "";
        const bounds = chip.getBoundingClientRect();
        const style = getComputedStyle(chip);
        const scale = bounds.width / parseFloat(style.width);
        const radius = Math.min(parseFloat(style.borderTopRightRadius) * scale, bounds.width / 2, bounds.height / 2);
        const range = document.createRange();
        range.selectNodeContents(chip.lastElementChild!);
        const clearances = [...range.getClientRects()].map((line) => {
          const fromEdge = Math.max(0, Math.min(radius, line.top - bounds.top, bounds.bottom - line.bottom));
          const inset = radius - Math.sqrt(radius ** 2 - (radius - fromEdge) ** 2);
          return Math.min(line.left - bounds.left, bounds.right - line.right) - inset;
        });
        return { text: chip.textContent, lines: clearances.length, clearance: Math.min(...clearances) };
      });
    }, enlargement);
    expect(corners[2].text).toBe(longLabel);
    expect(corners[2].lines).toBeGreaterThan(1);
    for (const chip of corners) {
      expect(chip.clearance, `${enlargement}: text must stay inside the chip's rounded corners`).toBeGreaterThanOrEqual(-1);
    }
  }
});

test("long identifiers wrap without losing text at a narrow host width", async ({ page }) => {
  const identifier = `TRACE_${"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_".repeat(3)}`;
  const fixture = structuredClone(catalog);
  const nodes = fixture.entries[0].artifact.messages[0].createSurface.components;
  for (const id of ["body", "sectionHeading"]) {
    const node = nodes.find((candidate) => candidate.id === id)!;
    Object.assign(node, { text: identifier });
  }
  await openSurface(page, fixture);
  await page.setViewportSize({ width: 390, height: 844 });
  const measured = await page.evaluate(() => {
    const root = document.querySelector(".chat-widget-host .lp-preview-host")!.shadowRoot!;
    return ["body", "sectionHeading"].map((id) => {
      const node = root.querySelector<HTMLElement>(`[data-lp-test-id="${id}"]`)!;
      return { text: node.textContent, scrollWidth: node.scrollWidth, clientWidth: node.clientWidth };
    });
  });
  for (const node of measured) {
    expect(node.text).toBe(identifier);
    expect(node.scrollWidth).toBeLessThanOrEqual(node.clientWidth + 1);
  }
});

test("text keeps the stack gap and a data block gets the block gap above it", async ({ page }) => {
  await openSurface(page);

  // Text after text is one paragraph, not two sections.
  expect(await spacing(page, "title", "body")).toEqual({ gap: STACK_GAP, marginTop: "0px" });

  // A block after text, and a block after a block, both open a new section.
  expect(await spacing(page, "body", "blockOne")).toEqual({
    gap: BLOCK_GAP,
    marginTop: `${BLOCK_GAP - STACK_GAP}px`,
  });
  expect(await spacing(page, "blockOne", "blockTwo")).toEqual({
    gap: BLOCK_GAP,
    marginTop: `${BLOCK_GAP - STACK_GAP}px`,
  });

  // The caption after a block belongs to that block, so it stays close.
  expect(await spacing(page, "blockTwo", "caption")).toEqual({ gap: STACK_GAP, marginTop: "0px" });
});

test("the first child of a stack is never pushed down", async ({ page }) => {
  await openSurface(page);
  const first = await page.evaluate(() => {
    const node = [...document.querySelector(".chat-widget-host .lp-preview-host")!.shadowRoot!.querySelectorAll<HTMLElement>("*")].find(
      (candidate) => candidate.dataset.lpTestId === "nestedFirst",
    );
    return node ? getComputedStyle(node).marginTop : null;
  });
  expect(first).toBe("0px");
  expect(await spacing(page, "nestedFirst", "nestedSecond")).toEqual({
    gap: BLOCK_GAP,
    marginTop: `${BLOCK_GAP - STACK_GAP}px`,
  });
});

test("an author-set gap keeps its meaning and horizontal rows are untouched", async ({ page }) => {
  await openSurface(page);

  // Tightened by the author: the xs gap stands, with nothing added.
  const tight = await spacing(page, "tightText", "tightBlock");
  expect(tight.marginTop).toBe("0px");
  expect(tight.gap).toBeLessThan(STACK_GAP);

  // Loosened by the author: the lg gap stands, and never doubles up.
  const loose = await spacing(page, "looseText", "looseBlock");
  expect(loose.marginTop).toBe("0px");
  expect(loose.gap).toBe(24);

  // A horizontal row lays its children out across, so nothing is pushed down.
  const rowMargins = await page.evaluate(() =>
    [...document.querySelector(".chat-widget-host .lp-preview-host")!.shadowRoot!.querySelectorAll<HTMLElement>("*")]
      .filter((node) => node.dataset.lpTestId === "rowBlockOne" || node.dataset.lpTestId === "rowBlockTwo")
      .map((node) => getComputedStyle(node).marginTop),
  );
  expect(rowMargins).toEqual(["0px", "0px"]);
});

test("a new section sits further from the content above it than a block does", async ({ page }) => {
  await openSurface(page);

  // Inside a section: a block after text gets the block gap, its caption stays close.
  expect(await spacing(page, "nested", "sectionBlock")).toEqual({
    gap: BLOCK_GAP,
    marginTop: `${BLOCK_GAP - STACK_GAP}px`,
  });
  expect(await spacing(page, "sectionBlock", "sectionCaption")).toEqual({ gap: STACK_GAP, marginTop: "0px" });

  // The column that opens with a heading is a new section: more space than any block got.
  const section = await spacing(page, "sectionCaption", "section");
  expect(section).toEqual({ gap: SECTION_GAP, marginTop: `${SECTION_GAP - STACK_GAP}px` });
  expect(section.gap).toBeGreaterThanOrEqual(BLOCK_GAP + 8);
});

test("a heading that is first in its stack, or under its kicker, gets no extra space", async ({ page }) => {
  await openSurface(page);
  const margins = await page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelector(".chat-widget-host .lp-preview-host")!.shadowRoot!.querySelectorAll<HTMLElement>("*")]
        .filter((node) => ["title", "sectionHeading"].includes(node.dataset.lpTestId ?? ""))
        .map((node) => [node.dataset.lpTestId, getComputedStyle(node).marginTop]),
    ),
  );
  // The card's own title and the heading at the top of its section column.
  expect(margins).toEqual({ title: "0px", sectionHeading: "0px" });
  expect(await spacing(page, "sectionHeading", "sectionBody")).toEqual({ gap: STACK_GAP, marginTop: "0px" });
  expect(await spacing(page, "kicker", "kickedHeading")).toEqual({ gap: STACK_GAP, marginTop: "0px" });
});
