import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";

// This Host renders the shared carousel answer (ui-foundation/surface/contracts/fixtures/renderer/carousel.json)
// with the installed renderer. No backend or model is involved; the sample photos are served
// from the Playground's own copies.
const shotDir = process.env.LITTLEPRESS_CAROUSEL_SHOTS ?? "../../build/carousel";

async function open(page: Page, query = "") {
  await page.route("https://littlepress.ai/samples/images/*", async route => {
    const name = new URL(route.request().url()).pathname.split("/").pop()!;
    route.fulfill({ contentType: "image/webp", body: await readFile(`public/samples/images/${name}`) });
  });
  // Only the page itself: its module, `/tests/fixtures/carousel-host.tsx`, comes from Vite.
  await page.route(url => url.pathname === "/carousel-host", route => route.fulfill({
    contentType: "text/html",
    body: `<html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import("/tests/fixtures/carousel-host.tsx");
    </script></body></html>`,
  }));
  await page.goto(`/carousel-host${query}`);
  await expect(page.locator(".lp-carousel")).toHaveCount(2);
}

const hotels = (page: Page) => page.getByRole("region", { name: "Hotels near Kyoto Station" });
const track = (page: Page) => hotels(page).locator(".lp-carousel-track");
const count = (page: Page) => hotels(page).locator(".lp-carousel-count");
const scrollLeft = (page: Page) => track(page).evaluate(element => element.scrollLeft);

test("a carousel names itself and each item, and shows the next card peeking", async ({ page }) => {
  await open(page);
  const carousel = hotels(page);
  await expect(carousel).toHaveAttribute("aria-roledescription", "carousel");
  await expect(carousel.getByRole("group", { name: /^Item \d of 3$/ })).toHaveCount(3);
  await expect(page.getByRole("region", { name: "Guest photos" }).getByRole("group", { name: /^Item \d of 4$/ })).toHaveCount(4);
  await expect(count(page)).toHaveText("1 / 3");
  // Two cards side by side in a 720 column, and a tenth of the row left for the third.
  const [row, first, third] = await Promise.all([
    track(page).boundingBox(),
    carousel.getByRole("group", { name: "Item 1 of 3" }).boundingBox(),
    carousel.getByRole("group", { name: "Item 3 of 3" }).boundingBox(),
  ]);
  expect(Math.round(first!.width)).toBe(Math.round((row!.width * 0.9 - 20) / 2));
  expect(third!.x).toBeLessThan(row!.x + row!.width);
  await expect(carousel.getByRole("button", { name: "Previous item" })).toBeDisabled();
  await page.locator(".a2ui-surface").screenshot({ path: `${shotDir}/web-carousel.png`, animations: "disabled" });
});

test("the arrows and the arrow keys move one item at a time and stop at the ends", async ({ page }) => {
  await open(page, "?width=375");
  const carousel = hotels(page);
  const next = carousel.getByRole("button", { name: "Next item" });
  const previous = carousel.getByRole("button", { name: "Previous item" });
  await next.click();
  await expect(count(page)).toHaveText("2 / 3");
  await expect(previous).toBeEnabled();
  await next.click();
  await expect(count(page)).toHaveText("3 / 3");
  await expect(next).toBeDisabled();
  // A screen reader hears where the arrow went.
  await expect(carousel.locator("[aria-live=polite]")).toHaveText("Item 3 of 3");
  await track(page).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(count(page)).toHaveText("2 / 3");
  await page.keyboard.press("Home");
  await expect(count(page)).toHaveText("1 / 3");
  await page.keyboard.press("End");
  await expect(count(page)).toHaveText("3 / 3");
  await expect(next).toBeDisabled();
  await page.locator(".a2ui-surface").screenshot({ path: `${shotDir}/web-carousel-375-end.png`, animations: "disabled" });
});

test("in a wide column the count and the announcement both name the first card in view", async ({ page }) => {
  await open(page);
  const carousel = hotels(page);
  const live = carousel.locator("[aria-live=polite]");
  const next = carousel.getByRole("button", { name: "Next item" });
  // Two cards side by side: one step reaches the end, where cards 2 and 3 are in view.
  await next.click();
  await expect(count(page)).toHaveText("2 / 3");
  await expect(live).toHaveText("Item 2 of 3");
  await expect(next).toBeDisabled();
  await track(page).focus();
  await page.keyboard.press("Home");
  await expect(count(page)).toHaveText("1 / 3");
  await expect(live).toHaveText("Item 1 of 3");
  await page.keyboard.press("End");
  await expect(count(page)).toHaveText("2 / 3");
  await expect(live).toHaveText("Item 2 of 3");
  // Already at the end: End moves nothing, so nothing new is announced.
  await expect(live).toHaveText("", { timeout: 4000 });
  await page.keyboard.press("End");
  await page.waitForTimeout(500);
  await expect(live).toHaveText("");
});

test("when every card fits there is no count, no arrows and nothing to announce", async ({ page }) => {
  await open(page, "?visible=3");
  const carousel = hotels(page);
  await expect(carousel.getByRole("group", { name: /^Item \d of 3$/ })).toHaveCount(3);
  await expect(count(page)).toHaveCount(0);
  await expect(carousel.getByRole("button", { name: /item$/ })).toHaveCount(0);
  const [row, last] = await Promise.all([track(page).boundingBox(), carousel.getByRole("group", { name: "Item 3 of 3" }).boundingBox()]);
  expect(last!.x + last!.width).toBeLessThanOrEqual(row!.x + row!.width + 1);
  await carousel.getByRole("button", { name: "Book" }).first().focus();
  await page.keyboard.press("End");
  await page.waitForTimeout(500);
  await expect(carousel.locator("[aria-live=polite]")).toHaveText("");
  expect(await scrollLeft(page)).toBe(0);
  // A narrow column that fits only one card scrolls again, with its count and arrows.
  await open(page, "?visible=3&width=375");
  await expect(count(page)).toHaveText("1 / 3");
  await expect(hotels(page).getByRole("button", { name: "Next item" })).toBeEnabled();
});

test("a photo with a Host event and no alt text or caption is still a named button", async ({ page }) => {
  await open(page, "?unnamed");
  const photo = page.locator('[data-action="true"]');
  await expect(photo).toHaveAccessibleName("Open image");
  await photo.click();
  await expect(page.getByLabel("Host events")).toContainText('open_photo {"photo":"lobby"}');
});

test("in a very narrow column a card first takes 160 px, or the whole row when that is narrower", async ({ page }) => {
  for (const [width, expected] of [[160, 160], [120, 120]] as const) {
    await open(page, `?width=${width + 200}`);
    // Shrink the row itself to the width under test, as a narrow Host column would.
    await track(page).evaluate((element, size) => { element.style.width = `${size}px`; }, width);
    const first = hotels(page).getByRole("group", { name: "Item 1 of 3" });
    await expect.poll(async () => Math.round((await first.boundingBox())!.width)).toBe(expected);
  }
});

/** Every character centre of the card's text that something other than the card would take a tap on. */
async function coveredText(page: Page, card: import("@playwright/test").Locator) {
  return card.evaluate(element => {
    const covered: string[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      for (let at = 0; at < text.length; at += 1) {
        if (!text[at].trim()) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect();
        // Only what is on screen: the row clips cards that are scrolled away.
        const row = element.closest(".lp-carousel-track")!.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        if (box.width === 0 || x < row.left || x > row.right || y < 0 || y > innerHeight) continue;
        const hit = document.elementFromPoint(x, y);
        if (!hit || !element.contains(hit)) covered.push(`${text[at]} in "${text.trim()}" under ${hit?.className ?? "nothing"}`);
      }
    }
    return covered;
  });
}

test("no button covers a card's words, in a 120 or 160 px row or a wide one", async ({ page }) => {
  for (const [query, size] of [["?width=520", 120], ["?width=520", 160], ["", 0]] as const) {
    await open(page, query);
    if (size) await track(page).evaluate((element, width) => { element.style.width = `${width}px`; }, size);
    const first = hotels(page).getByRole("group", { name: "Item 1 of 3" });
    if (size) await expect.poll(async () => Math.round((await first.boundingBox())!.width)).toBe(size);
    for (const name of ["Item 1 of 3", "Item 2 of 3"]) {
      expect(await coveredText(page, hotels(page).getByRole("group", { name })), `${size || "wide"} ${name}`).toEqual([]);
    }
    // The buttons sit below the row, beside the count.
    const [row, next] = await Promise.all([track(page).boundingBox(), hotels(page).getByRole("button", { name: "Next item" }).boundingBox()]);
    expect(next!.y).toBeGreaterThanOrEqual(row!.y + row!.height);
    if (size === 160) {
      await page.locator(".a2ui-surface").screenshot({ path: `${shotDir}/web-narrow.png`, animations: "disabled" });
    }
  }
  await open(page, "?visible=3&width=1000");
  await page.locator(".a2ui-surface").screenshot({ path: `${shotDir}/web-three-cards.png`, animations: "disabled" });
});

/** The characters of an item that the row cuts off: outside it, or clipped at its corners. */
async function clippedText(item: import("@playwright/test").Locator) {
  return item.evaluate(element => {
    const clipped: string[] = [];
    const row = element.closest(".lp-carousel-track")!.getBoundingClientRect();
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent ?? "";
      for (let at = 0; at < text.length; at += 1) {
        if (!text[at].trim()) continue;
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const box = range.getBoundingClientRect();
        const inside = box.left >= row.left - 0.5 && box.right <= row.right + 0.5 && box.top >= row.top - 0.5 && box.bottom <= row.bottom + 0.5;
        // A rounded clip cuts a glyph's corner while its box stays inside: hit-test the corners too.
        const corners = [[box.left + 1, box.top + 1], [box.left + 1, box.bottom - 1], [box.right - 1, box.top + 1], [box.right - 1, box.bottom - 1]];
        const reachable = corners.every(([x, y]) => element.contains(document.elementFromPoint(x, y)));
        if (!inside || !reachable) clipped.push(`${text[at]} in "${text.trim()}"`);
      }
    }
    return clipped;
  });
}

test("the first and last items' words are whole in the row at its start and end", async ({ page }) => {
  for (const width of [375, 720]) {
    await open(page, `?width=${width}`);
    for (const name of ["Hotels near Kyoto Station", "Guest photos"]) {
      const carousel = page.getByRole("region", { name });
      const row = carousel.locator(".lp-carousel-track");
      const items = carousel.getByRole("group", { name: /^Item \d of \d$/ });
      await row.evaluate(element => element.scrollTo({ left: 0, behavior: "instant" }));
      await page.evaluate(() => new Promise(requestAnimationFrame));
      expect(await clippedText(items.first()), `${width} ${name} start`).toEqual([]);
      await row.evaluate(element => element.scrollTo({ left: element.scrollWidth, behavior: "instant" }));
      await page.evaluate(() => new Promise(requestAnimationFrame));
      expect(await clippedText(items.last()), `${width} ${name} end`).toEqual([]);
    }
  }
});

test("a swipe scrolls and snaps to an item, and Tab reaches a card that is off screen", async ({ page }) => {
  await open(page, "?width=375");
  await track(page).evaluate(element => element.scrollBy({ left: 120, behavior: "instant" }));
  await expect.poll(() => scrollLeft(page)).toBeGreaterThan(200);
  await expect(count(page)).toHaveText("2 / 3");
  await track(page).evaluate(element => element.scrollTo({ left: 0, behavior: "instant" }));
  await expect(count(page)).toHaveText("1 / 3");
  // Every item stays in reading order: focus on the last card's button scrolls it into view.
  await hotels(page).getByRole("button", { name: "Book" }).nth(2).focus();
  await expect.poll(() => scrollLeft(page)).toBeGreaterThan(400);
  await expect(count(page)).toHaveText("3 / 3");
});

test("a photo opens in the preview, Esc closes it and focus goes back to the photo", async ({ page }) => {
  await open(page);
  const photo = page.getByRole("button", { name: "The hotel lobby at night, open preview" });
  await photo.click();
  const dialog = page.getByRole("dialog", { name: "Lobby" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("img", { name: "The hotel lobby at night" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close preview" })).toBeFocused();
  await page.screenshot({ path: `${shotDir}/web-preview.png`, animations: "disabled" });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(photo).toBeFocused();
  // The close button closes it too.
  const room = page.getByRole("button", { name: "A bright room with a double bed, open preview" }).last();
  await room.click();
  await page.getByRole("button", { name: "Close preview" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(room).toBeFocused();
});

test("a photo with a Host event sends it instead of opening the preview", async ({ page }) => {
  await open(page);
  const photo = page.locator('[data-action="true"]');
  await expect(photo).toHaveAccessibleName("The hotel lobby at night");
  await photo.click();
  await expect(page.getByLabel("Host events")).toContainText('open_photo {"photo":"lobby"}');
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("while the answer streams, the arrows, the preview and the Host event wait", async ({ page }) => {
  await open(page, "?streaming");
  await expect(hotels(page).getByRole("button", { name: "Next item" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "The hotel lobby at night, open preview" })).toBeDisabled();
  await expect(page.locator('[data-action="true"]')).toBeDisabled();
  await track(page).focus();
  await page.keyboard.press("End");
  await expect(count(page)).toHaveText("1 / 3");
});
