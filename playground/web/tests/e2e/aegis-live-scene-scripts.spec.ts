import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";

// A program compiled by `ui-check.mjs --scene-scripts`, as the service would serve it: one box drawn with three.js.
const PROGRAM = `(function () { "use strict"; function App() {
	return globalThis.React.createElement(ThreeScene, {
		label: "A tank",
		draw: function() {
			const stage = createStage({ mood: "studio" }), group = new THREE.Group();
			part(group, shape.box(1, 1, 1), material("paint", { color: "#c22" }), [0, .5, 0]);
			stage.add(group);
			stage.frame(group);
			stage.start();
		}
	});
}

;globalThis.__lpMount(App);
})();
`;

async function openLive(page: Page, events: object[] = [], sceneScripts?: boolean) {
  const turns: Array<Record<string, unknown>> = [];
  // Anything else the page asks for (models, keys) is simply not there.
  await page.route("**/api/**", (route) => route.fulfill({ status: 404, json: { detail: "not found" } }));
  await page.route("**/api/aegis/live/profiles*", (route) => route.fulfill({ json: { default: "general", profiles: [{ id: "general", name: "General" }] } }));
  await page.route("**/api/aegis/live/session", (route) => route.fulfill({ json: { session: "s1", profile: "general", local: false, web: false, search: false } }));
  await page.route("**/api/aegis/live/session/knowledge*", (route) => route.fulfill({ json: { text: "" } }));
  await page.route("**/api/aegis/live/turn", (route) => {
    turns.push(route.request().postDataJSON() as Record<string, unknown>);
    return route.fulfill({ json: { job_id: "t1" } });
  });
  await page.route("**/api/aegis/live/artifacts/*", async (route) => {
    // The pin the checker would give for the runtime files this page serves.
    const manifest = await (await page.request.get("/program-assets/aegis-quickjs-ui/2.3.0/manifest.json")).body();
    return route.fulfill({ json: {
      program: PROGRAM, sha256: createHash("sha256").update(PROGRAM, "utf8").digest("hex"), host_meta: null, scene_scripts: sceneScripts,
      runtime: { id: "aegis-quickjs-ui", version: "2.3.0", manifest_sha256: createHash("sha256").update(manifest).digest("hex") },
    } });
  });
  await page.route("**/api/aegis/live/events*", (route) => route.fulfill({
    status: 200,
    contentType: "text/event-stream",
    // Events are delivered once: the browser waits an hour before it would connect again.
    body: `${events.length ? "retry: 3600000\n\n" : ""}: connected\n\n${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}`,
  }));
  await page.goto("/playground/aegis");
  return turns;
}

const READY = [
  { type: "ui", job_id: "v1", status: "started", request: "A tank" },
  { type: "ui", job_id: "v1", status: "ready", title: "Tank", version: 1, output_tokens: 900, timing: [{ step: "ready", ms: 4000 }] },
];

function sceneModuleRequests(page: Page): string[] {
  const asked: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/three-stage.js")) asked.push(request.url()); });
  return asked;
}

test("a request says whether screens may draw with three.js, and the choice is kept", async ({ page }) => {
  let turns = await openLive(page);
  const ask = async () => {
    await page.getByLabel("Ask the assistant").fill("A pump station");
    await page.getByRole("button", { name: "Send" }).click();
  };
  const choice = page.getByRole("checkbox", { name: "Draw 3D with three.js" });
  await ask();
  // The mocked event stream ends at once, and the page waits up to 3 s for a new one before it sends the request.
  await expect.poll(() => turns.map((turn) => turn.scene_scripts), { timeout: 15_000 }).toEqual([false]);

  await page.getByRole("button", { name: "Options" }).click();
  await expect(choice).not.toBeChecked();
  await choice.click();
  await expect(choice).toBeChecked();
  await page.screenshot({ path: test.info().outputPath("scene-option.png") });

  turns = await openLive(page);  // the next visit
  await ask();
  await expect.poll(() => turns.map((turn) => turn.scene_scripts), { timeout: 15_000 }).toEqual([true]);
  await page.getByRole("button", { name: "Options" }).click();
  await expect(choice).toBeChecked();
});

test("a program marked for scene scripts draws its three.js scene", async ({ page }) => {
  const asked = sceneModuleRequests(page);
  await openLive(page, READY, true);
  await expect(page.frameLocator("iframe").first().getByRole("img", { name: "A tank" })).toBeVisible({ timeout: 20_000 });
  expect(asked).toHaveLength(1);
  await page.screenshot({ path: test.info().outputPath("scene.png") });
});

test("without the mark the scene shows a note and its module is never read", async ({ page }) => {
  const asked = sceneModuleRequests(page);
  await openLive(page, READY);
  const frame = page.frameLocator("iframe").first();
  await expect(frame.locator("lp-three-scene")).toContainText(/3D/, { timeout: 20_000 });
  await expect(frame.locator("canvas")).toHaveCount(0);
  expect(asked).toEqual([]);
});
