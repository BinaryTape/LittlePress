import { expect, test } from "@playwright/test";
import { openWidgetPreset } from "./openPreset";

const cases = [
  { title: "Compare stays with photos", images: ["Cedar Lantern House", "Glasshouse Central", "The Sunlit Courtyard at Oriel Gardens", "Tidewood Riverside"], prices: [148, 126, 172, 159],
    facts: ["Free cancellation until 18:00 two days before arrival", "Free cancellation until the day before arrival", "Free cancellation until three days before arrival", "USD", "Old Quarter", "Station District", "Garden Quarter", "Canal Walk", "4.8 / 5", "4.5 / 5", "4.7 / 5", "4.6 / 5", "Non-refundable"] },
  { title: "Explore a bistro and its dishes", images: ["Dining room", "Window table", "Crisp sea bass with saffron fennel", "Wild mushroom tagliatelle"], prices: [28, 24],
    facts: ["Juniper Table", "Garden Quarter", "USD"] },
  { title: "Compare headphones with photos", images: ["Obsidian Quiet", "Oatweave Air", "Midnight Tide Studio"], prices: [129, 179, 229],
    facts: ["USD", "32 h (ANC on)", "48 h (ANC on)", "56 h (ANC on)", "240 g", "265 g", "285 g"] },
];

for (const width of [390, 1440]) {
  for (const sample of cases) {
    test(`${sample.title} keeps its photos, facts and actions at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.route("**/api/service/models", route => route.fulfill({ json: { engine: "offline", models: [], defaults: { widget: null, report: null } } }));
      // The Playground shows its own copy of the photos (public/samples/images); nothing is
      // fetched from the website.
      const websiteRequests: string[] = [];
      page.on("request", request => { if (request.url().startsWith("https://littlepress.ai/")) websiteRequests.push(request.url()); });
      let generationPosts = 0;
      page.on("request", request => {
        if (request.method() === "POST" && /widget-generations/.test(request.url())) generationPosts++;
      });
      await page.goto("/playground/flow/chat-widget");
      await openWidgetPreset(page, sample.title);
      const surface = page.locator(".chat-widget-host .a2ui-surface");
      const images = surface.getByRole("img");
      await expect(surface).toBeVisible();
      await expect(images).toHaveCount(sample.images.length);
      for (const name of sample.images) {
        const image = surface.getByRole("img", { name, exact: true });
        await image.scrollIntoViewIfNeeded();
        await expect(image).toBeVisible();
        await expect(image).toHaveAttribute("src", /^\/samples\/images\/[a-z0-9-]+\.webp$/);
        await expect.poll(() => image.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBeGreaterThan(900);
      }
      for (const [index, price] of sample.prices.entries()) {
        const offset = index + (sample.title === cases[1].title ? 2 : 0);
        const name = sample.images[offset];
        const row = surface.locator(".lp-card").filter({ hasText: name });
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(String(price));
        if (sample.title !== cases[1].title) {
          const box = await images.nth(offset).boundingBox();
          expect(box!.width).toBeCloseTo(56, 0);
          expect(box!.height).toBeCloseTo(56, 0);
        }
      }
      for (const fact of sample.facts) await expect(surface).toContainText(fact);
      await expect(surface).not.toContainText(/Fictional|AI-generated|sample_provenance/);
      if (width === 1440 && sample.title === cases[0].title) expect((await surface.boundingBox())!.height).toBeLessThanOrEqual(900);
      await expect(surface.getByRole("alert")).toHaveCount(0);
      expect(await surface.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
      expect(await page.evaluate(() => document.body.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
      if (sample.title === cases[0].title) {
        const ids = ["stay_cedar", "stay_glass", "stay_courtyard", "stay_river"];
        await expect(surface.getByRole("button")).toHaveCount(4);
        for (const [index, name] of sample.images.entries()) {
          const button = surface.getByRole("button", { name: new RegExp("^View\\s*,\\s*" + name + "$" ) });
          if (index === 0) {
            await button.focus();
            await expect(button).toBeFocused();
            await button.press("Enter");
          } else await button.click();
          await expect(page.locator(".chat-action-note")).toContainText("stay.view returned to the host");
          await expect(page.locator(".chat-action-note")).toContainText(`{"item_id":"${ids[index]}"}`);
        }
      } else await expect(surface.getByRole("button")).toHaveCount(0);
      expect(generationPosts).toBe(0);
      expect(websiteRequests).toEqual([]);
    });
  }
}
