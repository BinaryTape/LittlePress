import { expect, test } from "@playwright/test";

const pin = {
  version: "v1.0",
  schema: "agent_to_renderer",
  schema_commit: "05437cb7283a5f6e09eec4c4cd627d3f88072e48",
  media_type: "application/a2ui+json",
};
const catalog = "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json";

function sse(...events: Array<[string, unknown]>): string {
  return events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}

test("chat answer page toggles LP-MDX mode, plays an answer, and loads the live authoring guide", async ({ page }) => {
  const sentRequests: Array<Record<string, unknown>> = [];
  let guideCalls = 0;

  await page.route("**/api/service/answers/authoring-guide", async (route) => {
    guideCalls += 1;
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        format: "lp-mdx",
        guide: `# Writing the answer in LP-MDX\n\nLive guide v${guideCalls}.\n`,
        sha256: `${guideCalls}`.repeat(64),
      }),
    });
  });

  await page.route("**/api/service/answers/stream", async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    sentRequests.push(body);
    const snapshot = {
      contract_version: "1.0",
      artifact_id: "answer.1",
      request_id: "a.r1",
      run_id: "compile.1",
      surface_id: "a",
      revision: 1,
      protocol: pin,
      catalog: { id: catalog, version: "1.0.0" },
      messages: [
        {
          version: "v1.0",
          createSurface: {
            surfaceId: "a",
            catalogId: catalog,
            components: [
              { id: "root", component: "LPStack_Default", children: ["b1"] },
              {
                id: "b1",
                component: "LPRichText_Default",
                role: "body",
                content: [{ text: `Played as ${String(body.format)}` }],
              },
            ],
            dataModel: { runtimeState: { answerState: "done" } },
          },
        },
      ],
    };
    await route.fulfill({
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
      body: sse(["snapshot", snapshot], ["done", { revision: 1 }]),
    });
  });

  await page.goto("/playground/flow/chat-answer?lang=en-US");
  const toggle = page.getByRole("switch", { name: "LP-MDX mode" });
  await expect(toggle).toHaveAttribute("aria-checked", "true");

  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("done");
  expect(sentRequests[0]?.format).toBe("lp-mdx");
  expect(sentRequests[0]?.actions).toBeTruthy();
  expect(sentRequests[0]?.data).toBeTruthy();

  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("done");
  expect(sentRequests[1]?.format).toBe("markdown");
  expect(sentRequests[1]?.actions).toBeUndefined();
  expect(sentRequests[1]?.data).toBeUndefined();

  await page.getByRole("button", { name: "Authoring guide", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Live guide v1.");
  await expect(dialog).toContainText("111111111111");
  expect(guideCalls).toBe(1);

  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("button", { name: "Authoring guide", exact: true }).click();
  await expect(dialog).toContainText("Live guide v2.");
  await expect(dialog).toContainText("222222222222");
  expect(guideCalls).toBe(2);

  // Clipboard refusal gives inline guidance without an unhandled rejection.
  const pageErrors: string[] = [];
  page.on("pageerror", (err) => pageErrors.push(err.message));
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new DOMException("Denied", "NotAllowedError")) },
    });
  });
  await dialog.getByRole("button", { name: "Copy", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("Select the text below to copy manually.");
  expect(pageErrors).toEqual([]);
});

test("stopping while a script block is streaming shows fallback and keeps controls locked", async ({ page }) => {
  // Override fetch in page to keep the SSE stream open after emitting the streaming snapshot.
  await page.addInitScript((streamingBody) => {
    const origFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/service/answers/stream")) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(streamingBody));
            init?.signal?.addEventListener("abort", () => {
              try { controller.close(); } catch {}
            });
          },
        });
        return Promise.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
      }
      return origFetch(input, init);
    };
  }, sse(["snapshot", {
    contract_version: "1.0",
    artifact_id: "answer.1",
    request_id: "a.r1",
    run_id: "compile.1",
    surface_id: "a",
    revision: 1,
    protocol: pin,
    catalog: { id: catalog, version: "1.0.0" },
    messages: [
      {
        version: "v1.0",
        createSurface: {
          surfaceId: "a",
          catalogId: catalog,
          components: [
            { id: "root", component: "LPStack_Default", children: ["btn1", "aegis1"] },
            {
              id: "btn1",
              component: "LPButton_Default",
              label: "Select plan",
              action: { event: { name: "playground.confirm", context: { plan: "a" } } },
            },
            {
              id: "aegis1",
              component: "LPAegisBlock_Default",
              fallback: { text: "Interactive loan calculator fallback." },
              artifact: {
                schema_version: "1.0",
                artifact_id: "calc-1",
                artifact_revision: 1,
                bridge_version: 1,
                runtime: { id: "aegis-quickjs-ui", version: "2.0.0", manifest_sha256: "0".repeat(64) },
                source: { asset_key: "script-1.js", media_type: "text/javascript", size_bytes: 10, sha256: "0".repeat(64) },
                dependencies: [],
                inputs: {},
                outputs: {},
                required_actions: [],
                client_effects: [],
                fallback: { text: "Interactive loan calculator fallback." },
              },
            },
          ],
          dataModel: { runtimeState: { answerState: "streaming" } },
        },
      },
    ],
  }]));

  await page.goto("/playground/flow/chat-answer?lang=en-US");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  const preview = page.locator("section[aria-label='Answer as drawn']");
  await expect(preview.locator("[data-aegis-state='streaming']")).toHaveAttribute("aria-busy", "true");
  await expect(preview.locator("iframe")).toHaveCount(0);

  await page.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  await expect(preview.locator("[data-aegis-state='streaming']")).toHaveCount(0);
  await expect(preview.locator("[aria-busy='true']")).toHaveCount(0);
  await expect(preview).toContainText("Interactive loan calculator fallback.");
  await expect(preview.locator("iframe")).toHaveCount(0);
  // Button must stay locked because the stopped answer is not complete.
  await expect(preview.getByRole("button", { name: "Select plan" })).toBeDisabled();
});

test("an SSE disconnect while a script block is streaming settles to fallback and keeps controls locked", async ({ page }) => {
  await page.route("**/api/service/answers/stream", async (route) => {
    const streamingSnapshot = {
      contract_version: "1.0",
      artifact_id: "answer.1",
      request_id: "a.r1",
      run_id: "compile.1",
      surface_id: "a",
      revision: 1,
      protocol: pin,
      catalog: { id: catalog, version: "1.0.0" },
      messages: [
        {
          version: "v1.0",
          createSurface: {
            surfaceId: "a",
            catalogId: catalog,
            components: [
              { id: "root", component: "LPStack_Default", children: ["btn1", "aegis1"] },
              {
                id: "btn1",
                component: "LPButton_Default",
                label: "Select plan",
                action: { event: { name: "playground.confirm", context: { plan: "a" } } },
              },
              {
                id: "aegis1",
                component: "LPAegisBlock_Default",
                fallback: { text: "Interactive loan calculator fallback." },
                artifact: {
                  schema_version: "1.0",
                  artifact_id: "calc-1",
                  artifact_revision: 1,
                  bridge_version: 1,
                  runtime: { id: "aegis-quickjs-ui", version: "2.0.0", manifest_sha256: "0".repeat(64) },
                  source: { asset_key: "script-1.js", media_type: "text/javascript", size_bytes: 10, sha256: "0".repeat(64) },
                  dependencies: [],
                  inputs: {},
                  outputs: {},
                  required_actions: [],
                  client_effects: [],
                  fallback: { text: "Interactive loan calculator fallback." },
                },
              },
            ],
            dataModel: { runtimeState: { answerState: "streaming" } },
          },
        },
      ],
    };
    // Stream closes right after the streaming snapshot without sending `done`.
    await route.fulfill({
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
      body: sse(["snapshot", streamingSnapshot]),
    });
  });

  await page.goto("/playground/flow/chat-answer?lang=en-US");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("ended before the answer was done");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  const preview = page.locator("section[aria-label='Answer as drawn']");
  await expect(preview.locator("[data-aegis-state='streaming']")).toHaveCount(0);
  await expect(preview.locator("[aria-busy='true']")).toHaveCount(0);
  await expect(preview).toContainText("Interactive loan calculator fallback.");
  await expect(preview.locator("iframe")).toHaveCount(0);
  await expect(preview.getByRole("button", { name: "Select plan" })).toBeDisabled();
});

test("an SSE read error while a script block is streaming settles to fallback and keeps controls locked", async ({ page }) => {
  await page.addInitScript((streamingBody) => {
    const origFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/api/service/answers/stream")) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(streamingBody));
            setTimeout(() => controller.error(new TypeError("network reset")), 40);
          },
        });
        return Promise.resolve(new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } }));
      }
      return origFetch(input, init);
    };
  }, sse(["snapshot", {
    contract_version: "1.0",
    artifact_id: "answer.1",
    request_id: "a.r1",
    run_id: "compile.1",
    surface_id: "a",
    revision: 1,
    protocol: pin,
    catalog: { id: catalog, version: "1.0.0" },
    messages: [
      {
        version: "v1.0",
        createSurface: {
          surfaceId: "a",
          catalogId: catalog,
          components: [
            { id: "root", component: "LPStack_Default", children: ["btn1", "aegis1"] },
            {
              id: "btn1",
              component: "LPButton_Default",
              label: "Select plan",
              action: { event: { name: "playground.confirm", context: { plan: "a" } } },
            },
            {
              id: "aegis1",
              component: "LPAegisBlock_Default",
              fallback: { text: "Interactive loan calculator fallback." },
              artifact: {
                schema_version: "1.0",
                artifact_id: "calc-1",
                artifact_revision: 1,
                bridge_version: 1,
                runtime: { id: "aegis-quickjs-ui", version: "2.0.0", manifest_sha256: "0".repeat(64) },
                source: { asset_key: "script-1.js", media_type: "text/javascript", size_bytes: 10, sha256: "0".repeat(64) },
                dependencies: [],
                inputs: {},
                outputs: {},
                required_actions: [],
                client_effects: [],
                fallback: { text: "Interactive loan calculator fallback." },
              },
            },
          ],
          dataModel: { runtimeState: { answerState: "streaming" } },
        },
      },
    ],
  }]));

  await page.goto("/playground/flow/chat-answer?lang=en-US");
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("status")).toContainText("ended before the answer was done");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();
  const preview = page.locator("section[aria-label='Answer as drawn']");
  await expect(preview.locator("[data-aegis-state='streaming']")).toHaveCount(0);
  await expect(preview.locator("[aria-busy='true']")).toHaveCount(0);
  await expect(preview).toContainText("Interactive loan calculator fallback.");
  await expect(preview.locator("iframe")).toHaveCount(0);
  await expect(preview.getByRole("button", { name: "Select plan" })).toBeDisabled();
});
