import { expect, test, type Page } from "@playwright/test";

const PROFILES = {
  en: {
    default: "elder-iphone",
    profiles: [
      {
        id: "elder-iphone",
        name: "Older Adult · iPhone",
        description: "Large type and calm step-by-step phone guidance.",
        starters: ["What is the community senior care hotline?"],
        has_local: true,
      },
    ],
  },
  zh: {
    default: "elder-iphone",
    profiles: [
      {
        id: "elder-iphone",
        name: "长辈 · iPhone",
        description: "大字号、一步一步耐心的手机操作指导。",
        starters: ["社区助老热线是多少？"],
        has_local: true,
      },
    ],
  },
} as const;

const KNOWLEDGE = {
  en: "Community senior care hotline: 6200-1234",
  zh: "社区助老热线：6200-1234",
} as const;

async function mockLiveApi(
  page: Page,
  options: {
    delayEnProfiles?: Promise<void>;
    delayZhProfiles?: Promise<void>;
    delaySecondSession?: Promise<void>;
    expireFirstTurn?: boolean;
  } = {},
) {
  let sessionCount = 0;
  const sessionLanguages = new Map<string, "en" | "zh">();
  let turnRequests = 0;
  const knowledgePosts: Array<{ session: string; text: string }> = [];

  await page.route("**/api/aegis/live/profiles*", async (route) => {
    const lang = new URL(route.request().url()).searchParams.get("lang") === "zh" ? "zh" : "en";
    if (lang === "en" && options.delayEnProfiles) {
      await options.delayEnProfiles;
    }
    if (lang === "zh" && options.delayZhProfiles) {
      await options.delayZhProfiles;
    }
    await route.fulfill({ json: PROFILES[lang] });
  });

  await page.route("**/api/aegis/live/session", async (route) => {
    const body = (route.request().postDataJSON() ?? {}) as { language?: string };
    const lang = body.language === "zh" ? "zh" : "en";
    const id = `sess-${++sessionCount}`;
    if (sessionCount === 2 && options.delaySecondSession) {
      await options.delaySecondSession;
    }
    sessionLanguages.set(id, lang);
    await route.fulfill({ json: { session: id, profile: "elder-iphone", local: true, web: true, search: true } });
  });

  await page.route("**/api/aegis/live/session/knowledge*", async (route) => {
    if (route.request().method() === "POST") {
      const body = (route.request().postDataJSON() ?? {}) as { session?: string; text?: string };
      knowledgePosts.push({ session: body.session ?? "", text: body.text ?? "" });
      await route.fulfill({ json: { paragraphs: 1 } });
      return;
    }
    const session = new URL(route.request().url()).searchParams.get("session") ?? "";
    const lang = sessionLanguages.get(session) ?? "en";
    await route.fulfill({ json: { text: KNOWLEDGE[lang] } });
  });

  await page.route("**/api/aegis/live/events*", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      headers: { "Cache-Control": "no-cache" },
      body: ": connected\n\n",
    });
  });

  await page.route("**/api/aegis/live/turn", async (route) => {
    turnRequests += 1;
    if (options.expireFirstTurn && turnRequests === 1) {
      await route.fulfill({ status: 404, json: { detail: "session expired" } });
      return;
    }
    await route.fulfill({ json: { job_id: `job-${turnRequests}` } });
  });

  return {
    getSessionCount: () => sessionCount,
    getTurnRequests: () => turnRequests,
    getKnowledgePosts: () => knowledgePosts,
  };
}

test("language switch while idle updates starters and untouched default local knowledge", async ({ page }) => {
  const api = await mockLiveApi(page);

  await page.goto("/playground/aegis?lang=en");
  await expect(page.getByRole("button", { name: "What is the community senior care hotline?" })).toBeVisible();
  expect(api.getSessionCount()).toBe(1);

  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await page.keyboard.press("Escape");

  await expect(page.getByRole("button", { name: "社区助老热线是多少？" })).toBeVisible();
  await expect.poll(() => api.getSessionCount()).toBe(2);

  await page.getByRole("button", { name: "选项" }).click();
  await expect(page.getByLabel("本地知识库文档")).toHaveValue(KNOWLEDGE.zh);
});

test("delayed language switch does not wipe a message sent before /profiles returns", async ({ page }) => {
  let releaseZhProfiles!: () => void;
  const zhProfilesReady = new Promise<void>((resolve) => {
    releaseZhProfiles = resolve;
  });
  const api = await mockLiveApi(page, { delayZhProfiles: zhProfilesReady });

  await page.goto("/playground/aegis?lang=en");
  await expect(page.getByRole("button", { name: "What is the community senior care hotline?" })).toBeVisible();
  expect(api.getSessionCount()).toBe(1);

  // Switch language to Chinese while `/profiles?lang=zh` is still in flight.
  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await page.keyboard.press("Escape");

  // Send a message before the delayed `/profiles?lang=zh` response arrives.
  const composer = page.getByLabel("向助手提问");
  await composer.fill("社区助老热线是多少？");
  await page.getByRole("button", { name: "发送" }).click();

  const log = page.getByRole("log", { name: "对话记录" });
  await expect(log).toContainText("社区助老热线是多少？");
  await expect.poll(() => api.getTurnRequests()).toBe(1);

  // Release the delayed `/profiles?lang=zh` response and confirm the active conversation stays intact.
  releaseZhProfiles();
  await page.waitForTimeout(300);

  await expect(log).toContainText("社区助老热线是多少？");
  expect(api.getSessionCount()).toBe(1);
});

test("late initial English /profiles response cannot overwrite a Chinese switch during startup", async ({ page }) => {
  let releaseEnProfiles!: () => void;
  const enProfilesReady = new Promise<void>((resolve) => {
    releaseEnProfiles = resolve;
  });
  const api = await mockLiveApi(page, { delayEnProfiles: enProfilesReady });

  await page.goto("/playground/aegis?lang=en");
  // Switch to Chinese before the initial English `/profiles` request has returned.
  await page.locator(".workspace-settings-trigger").click();
  await page.locator("#workspace-interface-language").selectOption("zh");
  await page.keyboard.press("Escape");

  await expect(page.getByRole("button", { name: "社区助老热线是多少？" })).toBeVisible();
  await expect.poll(() => api.getSessionCount()).toBe(1);

  // Release the stale initial English `/profiles` response and confirm Chinese UI & session stay intact.
  releaseEnProfiles();
  await page.waitForTimeout(300);

  await expect(page.getByRole("button", { name: "社区助老热线是多少？" })).toBeVisible();
  await expect(page.getByRole("button", { name: "What is the community senior care hotline?" })).toHaveCount(0);
  expect(api.getSessionCount()).toBe(1);

  await page.getByRole("button", { name: "选项" }).click();
  await expect(page.getByLabel("本地知识库文档")).toHaveValue(KNOWLEDGE.zh);
});

test("renewing an expired session reloads untouched default knowledge without POSTing it back", async ({ page }) => {
  const api = await mockLiveApi(page, { expireFirstTurn: true });

  await page.goto("/playground/aegis?lang=en");
  await expect(page.getByRole("button", { name: "What is the community senior care hotline?" })).toBeVisible();
  expect(api.getSessionCount()).toBe(1);

  // Trigger a 404 expired-session renewal without editing local knowledge.
  const composer = page.getByLabel("Ask the assistant");
  await composer.fill("社区助老热线是多少？");
  await page.getByRole("button", { name: "Send" }).click();

  await expect.poll(() => api.getSessionCount()).toBe(2);
  await expect.poll(() => api.getTurnRequests()).toBe(2);
  expect(api.getKnowledgePosts()).toEqual([]);

  await page.getByRole("button", { name: "Options" }).click();
  await expect(page.getByLabel("Local knowledge document")).toHaveValue(KNOWLEDGE.en);
});

test("source switches and knowledge editor lock during renewal and stale /session/sources 404 cannot roll back", async ({ page }) => {
  let releaseRenewSession!: () => void;
  const renewSessionReady = new Promise<void>((resolve) => {
    releaseRenewSession = resolve;
  });
  let releaseStaleSources!: () => void;
  const staleSourcesReady = new Promise<void>((resolve) => {
    releaseStaleSources = resolve;
  });
  const api = await mockLiveApi(page, { expireFirstTurn: true, delaySecondSession: renewSessionReady });

  await page.route("**/api/aegis/live/session/sources", async (route) => {
    await staleSourcesReady;
    await route.fulfill({ status: 404, json: { detail: "session expired" } });
  });

  await page.goto("/playground/aegis?lang=en");
  await expect(page.getByRole("button", { name: "What is the community senior care hotline?" })).toBeVisible();
  expect(api.getSessionCount()).toBe(1);

  // Edit local knowledge and toggle Web search off BEFORE renewal starts (stale 404 held in flight).
  await page.getByRole("button", { name: "Options" }).click();
  await page.getByLabel("Local knowledge document").fill("My custom hotline: 9999-0000");
  const localSwitch = page.getByRole("checkbox", { name: "Local knowledge" });
  const webSwitch = page.getByRole("checkbox", { name: "Web search" });
  await webSwitch.click();
  await expect(webSwitch).not.toBeChecked();

  // Trigger a 404 turn so renewal POST /session starts and pauses in flight.
  await page.getByLabel("Ask the assistant").fill("What is my custom hotline?");
  await page.getByRole("button", { name: "Send" }).click();
  await expect.poll(() => api.getSessionCount()).toBe(2);

  // While renewal is in flight, source switches, knowledge editor, and Save are locked.
  await expect(localSwitch).toBeDisabled();
  await expect(webSwitch).toBeDisabled();
  await expect(page.getByLabel("Local knowledge document")).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();

  // Release renewal POST /session: pre-renewal edited knowledge is saved and controls re-enable.
  releaseRenewSession();
  await expect.poll(() => api.getTurnRequests()).toBe(2);
  expect(api.getKnowledgePosts()).toEqual([{ session: "sess-2", text: "My custom hotline: 9999-0000" }]);
  await expect(page.getByLabel("Local knowledge document")).toBeEnabled();
  await expect(webSwitch).toBeEnabled();

  // Releasing the stale sess-1 /session/sources 404 must NOT roll back sess-2's Web search state.
  releaseStaleSources();
  await page.waitForTimeout(300);
  await expect(webSwitch).not.toBeChecked();
});
