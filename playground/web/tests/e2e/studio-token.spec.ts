import { mkdir } from "node:fs/promises";
import { expect, test } from "@playwright/test";

const refused = { status: 401, json: { error: { code: "token_required", message: "Enter the Playground token (LITTLEPRESS_TOKEN).", retryable: false, details: [] } } };

test("a page opened without the link asks for the studio token once, then works with the cookie", async ({ page, context }) => {
  let unlocked = false;
  const tried: string[] = [];
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/studio/unlock") {
      const { token } = route.request().postDataJSON() as { token: string };
      tried.push(token);
      if (token !== "right-token") return route.fulfill({ status: 401, json: { error: { code: "token_invalid", message: "no", retryable: false, details: [] } } });
      unlocked = true;
      return route.fulfill({ status: 204, headers: { "Set-Cookie": "lp_studio_token=right-token; HttpOnly; SameSite=Strict; Path=/" } });
    }
    if (!unlocked) return route.fulfill(refused);
    if (url.pathname === "/api/service/models") return route.fulfill({ json: { engine: "offline", models: [], defaults: { widget: null, report: null } } });
    return route.fallback();
  });
  await page.goto("/playground/flow/chat-widget");
  const prompt = page.getByRole("dialog", { name: "Enter the Playground token" });
  await expect(prompt).toBeVisible();
  const field = prompt.getByLabel("Playground token", { exact: true });
  await expect(field).toHaveAttribute("type", "password");
  await expect(field).toBeFocused();
  await field.fill("wrong-token");
  await prompt.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect(prompt.getByRole("alert")).toHaveText("This is not the Playground token.");
  await mkdir("../../build/studio-token", { recursive: true });
  await page.screenshot({ path: "../../build/studio-token/prompt-wrong-1440.png", animations: "disabled" });
  await field.fill("  right-token ");
  await prompt.getByRole("button", { name: "Unlock", exact: true }).click();
  // The page reloads and asks again with the cookie the service set.
  await expect(prompt).toHaveCount(0);
  await expect(page.locator(".chat-composer")).toContainText("Offline engine");
  expect(tried).toEqual(["wrong-token", "right-token"]);
  expect((await context.cookies()).find((cookie) => cookie.name === "lp_studio_token")).toMatchObject({ httpOnly: true, sameSite: "Strict" });
});

test("the token prompt follows the interface language", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("lp-workspace-preferences-v1", JSON.stringify({ version: 1, interfaceLanguage: "zh" })));
  await page.route("**/api/**", (route) => route.fulfill(refused));
  await page.goto("/playground/flow/report");
  const prompt = page.getByRole("dialog", { name: "输入 Playground 口令" });
  await expect(prompt).toBeVisible();
  await expect(prompt.getByRole("button", { name: "解锁", exact: true })).toBeDisabled();
});
