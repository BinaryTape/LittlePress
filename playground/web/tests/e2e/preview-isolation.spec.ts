import { expect, test, type Locator, type Page, type Route, type TestInfo } from "@playwright/test";
import { openWidgetPreset, reportPresetPath } from "./openPreset";

// The Widget and Report previews render inside a shadow root (shared/preview/IsolatedPreview.tsx),
// so the tool's styles and theme cannot change how a surface looks. These tests change the
// tool's fonts and theme on purpose and check that the preview is unchanged, then check that
// what a Host relies on still works through the boundary.

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

/** Everything a careless tool theme could do: inherited properties, custom properties and element rules. */
const toolThemeChange = `
  :root, body, #root, .chat-widget-host, .report-body, .lp-preview-host {
    font-family: "Courier New", monospace !important;
    font-size: 23px !important;
    line-height: 3 !important;
    letter-spacing: 4px !important;
    color: rgb(255, 0, 0) !important;
    color-scheme: dark !important;
    text-align: right !important;
    --accent: rgb(255, 0, 0);
    --background: rgb(255, 0, 0);
    --text: rgb(255, 0, 0);
    --surface: rgb(255, 255, 0);
    --bg: rgb(0, 0, 255);
    --ink: rgb(0, 255, 0);
    --font-sans: cursive;
    --sys-sans: cursive;
    --body: 700 30px/3 cursive;
    --radius-card: 40px;
  }
  * { font-family: "Courier New", monospace !important; color: rgb(255, 0, 0) !important; }
  /* So the tool settles at once instead of animating into its new size. */
  *, *::before, *::after { transition: none !important; animation: none !important; }
  button, input, h1, h2, p, span { font-size: 30px !important; }
`;

/** The computed styles of the surface and a few kinds of element inside it. */
async function previewStyles(surface: Locator) {
  return surface.evaluate((root) => {
    const pick = (element: Element | null) => {
      if (!element) return null;
      const style = getComputedStyle(element);
      return {
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        letterSpacing: style.letterSpacing,
        color: style.color,
        backgroundColor: style.backgroundColor,
        textAlign: style.textAlign,
        colorScheme: style.colorScheme,
        width: element.getBoundingClientRect().width,
      };
    };
    return {
      surface: pick(root),
      heading: pick(root.querySelector("h2, .lp-title, .lp-heading")),
      text: pick(root.querySelector("p")),
      button: pick(root.querySelector("button")),
      input: pick(root.querySelector("input")),
    };
  });
}

const nextFrames = (page: Page) =>
  page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

/** Where the preview sits on the page, in document coordinates. */
const documentPosition = (surface: Locator) => surface.evaluate((element) => {
  const box = element.getBoundingClientRect();
  return { x: box.left + window.scrollX, y: box.top + window.scrollY };
});

/**
 * Applies the theme change. The tool's bigger text moves the preview down the page, and a
 * fractional move alone changes how glyphs are rasterised, so the preview's host is then
 * shifted back to its old document position before any pixels are compared.
 */
async function changeToolTheme(page: Page, surface: Locator) {
  const before = await documentPosition(surface);
  await page.addStyleTag({ content: toolThemeChange });
  // The tool's new fonts load and settle; shift the host until the preview is back where it was.
  const shift = { x: 0, y: 0 };
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await page.evaluate(() => document.fonts.ready);
    await nextFrames(page);
    const moved = await documentPosition(surface);
    if (moved.x === before.x && moved.y === before.y) break;
    shift.x += before.x - moved.x;
    shift.y += before.y - moved.y;
    await page.evaluate(({ x, y }) => {
      let style = document.getElementById("preview-shift");
      if (!style) {
        style = document.createElement("style");
        style.id = "preview-shift";
        document.head.append(style);
      }
      style.textContent = `.lp-preview-host { position: relative !important; left: ${x}px !important; top: ${y}px !important; }`;
    }, shift);
  }
  expect(await documentPosition(surface)).toEqual(before);
}

/**
 * The preview's pixels only. A fixed tool bar (the composer) that grows with the tool's
 * text can overlap the preview, and the page background shows at the card's rounded
 * corners, so while the picture is taken everything outside the preview is hidden (hidden
 * elements keep their space, so nothing moves) and the page background is plain white.
 * Both pictures are taken with the tool's animations and transitions finished: the theme
 * change below turns them off, so without this only the first picture has the tool's
 * shadcn controls still transitioning, which puts the overlapping composer on its own
 * layer and changes how the preview's text under it is anti-aliased.
 */
const previewPicture = (surface: Locator) => surface.screenshot({
  animations: "disabled",
  style: "html, body { background: #fff !important; } body * { visibility: hidden !important; } .lp-preview-host { visibility: visible !important; }",
});

/**
 * The two pictures match pixel for pixel, allowing a difference of up to 2 levels in a colour
 * channel: a tall preview captured beyond the viewport can anti-alias a hairline one level
 * differently between two captures. A changed font, colour or size moves far more than that.
 * On a difference both pictures are attached to the report.
 */
async function expectSamePicture(page: Page, after: Buffer, before: Buffer, testInfo: TestInfo) {
  const differing = after.equals(before) ? 0 : await page.evaluate(async ([a, b]) => {
    const pixels = async (base64: string) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext("2d")!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height);
    };
    const [x, y] = [await pixels(a), await pixels(b)];
    if (x.width !== y.width || x.height !== y.height) return x.width * x.height;
    let count = 0;
    for (let i = 0; i < x.data.length; i += 4) {
      if (Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2])) > 2) count += 1;
    }
    return count;
  }, [after.toString("base64"), before.toString("base64")]);
  if (differing) {
    await testInfo.attach("preview-before", { body: before, contentType: "image/png" });
    await testInfo.attach("preview-after", { body: after, contentType: "image/png" });
  }
  expect(differing, "pixels that changed after the tool theme changed").toBe(0);
}

async function offlineService(page: Page) {
  await page.route("**/api/**", (route: Route) => route.fulfill({ status: 503, body: "Unavailable" }));
}

test("changing the tool's fonts and theme leaves the Widget preview unchanged", async ({ page }, testInfo) => {
  await offlineService(page);
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: "Short profile form", exact: true }).click();
  const surface = page.locator(".chat-widget-host .a2ui-surface");
  await expect(surface.getByRole("button", { name: "Save profile" })).toBeVisible();
  // The surface really is inside a shadow root.
  expect(await surface.evaluate((element) => element.getRootNode() instanceof ShadowRoot)).toBe(true);

  const before = await previewStyles(surface);
  const pictureBefore = await previewPicture(surface);
  const toolTitle = page.getByRole("navigation", { name: "Preset navigation" }).locator("span");
  const toolFontBefore = await toolTitle.evaluate((element) => getComputedStyle(element).fontFamily);

  await changeToolTheme(page, surface);

  // The change did reach the tool…
  expect(await toolTitle.evaluate((element) => getComputedStyle(element).fontFamily)).not.toBe(toolFontBefore);
  expect(await toolTitle.evaluate((element) => getComputedStyle(element).color)).toBe("rgb(255, 0, 0)");
  // …and not the preview.
  expect(await previewStyles(surface)).toEqual(before);
  await expectSamePicture(page, await previewPicture(surface), pictureBefore, testInfo);
});

test("changing the tool's fonts and theme leaves the Report preview unchanged", async ({ page }, testInfo) => {
  await page.goto(reportPresetPath());
  const surface = page.locator(".report-body .a2ui-surface");
  await expect(surface.getByRole("heading", { level: 2 }).first()).toBeVisible();
  expect(await surface.evaluate((element) => element.getRootNode() instanceof ShadowRoot)).toBe(true);
  const before = await previewStyles(surface);
  const pictureBefore = await previewPicture(surface);
  await changeToolTheme(page, surface);
  expect(await page.locator(".report-header h1").evaluate((element) => getComputedStyle(element).color)).toBe("rgb(255, 0, 0)");
  expect(await previewStyles(surface)).toEqual(before);
  await expectSamePicture(page, await previewPicture(surface), pictureBefore, testInfo);
});

test("input inside the preview reaches the Host, and its arrow keys stay inside", async ({ page }) => {
  await offlineService(page);
  await page.goto("/playground/flow/chat-widget");
  await page.getByRole("button", { name: "Short profile form", exact: true }).click();
  const surface = page.locator(".chat-widget-host .a2ui-surface");
  const name = surface.getByRole("textbox", { name: /Display name/ });
  await name.fill("Ada Lovelace");
  await expect(name).toHaveValue("Ada Lovelace");
  // ← in a text field moves the caret; it must not switch the preset behind the preview.
  const title = page.getByRole("navigation", { name: "Preset navigation" }).locator("span");
  await expect(title).toHaveText("Short profile form");
  await name.press("ArrowLeft");
  await name.press("ArrowRight");
  await expect(title).toHaveText("Short profile form");
  await surface.getByRole("button", { name: "Save profile" }).click();
  // The action callback runs in the page's React tree and shows what the Host received.
  const note = page.locator(".chat-action-note");
  await expect(note).toContainText("returned to the host");
  await expect(note).toContainText("Ada Lovelace");
});

test("the preview is on the page in the same frame, so the transcript scrolls to it when it opens", async ({ page }) => {
  // The preview renders in its own React root; if it drew a frame late, the transcript's
  // scroll to the newest turn would run while the preview was still empty and stop short.
  await page.setViewportSize({ width: 390, height: 844 });
  await offlineService(page);
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  await expect(page.locator(".chat-widget-host .a2ui-surface")).toBeVisible();
  const transcript = page.locator(".chat-transcript");
  await expect.poll(() => transcript.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
  await expect.poll(() => transcript.evaluate((element) => Math.ceil(element.scrollTop + element.clientHeight) >= element.scrollHeight)).toBe(true);
});

test("the preview follows its container's width", async ({ page }) => {
  await offlineService(page);
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const surface = page.locator(".chat-widget-host .a2ui-surface");
  await expect(surface).toBeVisible();
  await page.locator(".chat-composer").getByRole("button", { name: "Options", exact: true }).click();
  const footprint = page.getByRole("group", { name: "Widget footprint" });
  const widths: Record<string, number> = {};
  const hostWidth = () => page.locator(".chat-widget-host").evaluate((element) => Math.round(element.getBoundingClientRect().width));
  const surfaceWidth = () => surface.evaluate((element) => Math.round(element.getBoundingClientRect().width));
  for (const label of ["Narrow", "Medium", "Wide"]) {
    await footprint.getByRole("button", { name: label, exact: true }).click();
    await expect(page.locator(".chat-widget-host")).toHaveClass(new RegExp(`footprint-${label.toLowerCase()}`));
    // The host animates its max-width; wait until it settles and the surface fills it.
    await expect.poll(async () => {
      const [host, inner] = [await hostWidth(), await surfaceWidth()];
      await new Promise((resolve) => setTimeout(resolve, 200));
      return host === (await hostWidth()) && inner === host;
    }).toBe(true);
    widths[label] = await surfaceWidth();
  }
  // Narrow and Medium are fixed widths; Wide is 840 or as wide as the column next to the open inspector.
  expect(widths.Narrow).toBe(380);
  expect(widths.Medium).toBe(560);
  expect(widths.Wide).toBeGreaterThan(widths.Medium);
  // The window narrows below the footprint: the surface narrows with its container.
  await page.getByRole("button", { name: "Close options", exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(async () => {
    const host = await page.locator(".chat-widget-host").evaluate((element) => Math.round(element.getBoundingClientRect().width));
    const inner = await surface.evaluate((element) => Math.round(element.getBoundingClientRect().width));
    return inner === host && inner < widths.Wide;
  }).toBe(true);
});

test("switching to the native long image and back keeps the Web preview isolated", async ({ page }, testInfo) => {
  await page.route("**/api/**", async (route: Route) => {
    const url = new URL(route.request().url());
    if (route.request().method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }
    if (url.pathname === "/api/preview/compose/render") {
      const profile = route.request().postDataJSON().device_profile as string;
      const canvas = {
        "pixel-10-pro": { width: 1280, height: 2856, density: "3" },
        "pixel-11-pro-fold-folded": { width: 1080, height: 2342, density: "2.4375" },
        "pixel-11-pro-fold-unfolded": { width: 2076, height: 2152, density: "2.4375" },
      }[profile];
      expect(canvas).toBeDefined();
      // Transport fixture only: a 1×1 PNG stands in for the Compose rendering.
      await route.fulfill({ status: 200, headers: {
        ...corsHeaders,
        "Content-Type": "image/png",
        "Access-Control-Expose-Headers": "X-LittlePress-Preview-Width,X-LittlePress-Preview-Height,X-LittlePress-Preview-Diagnostics,X-LittlePress-Preview-Density",
        "X-LittlePress-Preview-Width": String(canvas!.width),
        "X-LittlePress-Preview-Height": String(canvas!.height),
        "X-LittlePress-Preview-Diagnostics": "[]",
        "X-LittlePress-Preview-Density": canvas!.density,
      }, body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2n6sAAAAASUVORK5CYII=", "base64") });
      return;
    }
    await route.fulfill({ status: 503, headers: corsHeaders, body: "Unavailable" });
  });
  await page.goto("/playground/flow/chat-widget");
  await openWidgetPreset(page);
  const surface = page.locator(".chat-widget-host .a2ui-surface");
  await expect(surface.getByRole("button", { name: "Open boarding pass" })).toBeVisible();
  const before = await previewStyles(surface);
  const pictureBefore = await previewPicture(surface);

  await page.getByRole("button", { name: "Compose", exact: true }).click();
  // Saved presets carry their pinned snapshot; switching renderer must reach all three canvases.
  await expect(page.getByRole("img", { name: /Read-only Compose rendering of the generated widget/ })).toHaveCount(3);
  await expect(page.getByTestId("native-preview-failure")).toHaveCount(0);
  await expect(surface).toHaveCount(0);

  await page.getByRole("button", { name: "Web", exact: true }).click();
  await expect(surface.getByRole("button", { name: "Open boarding pass" })).toBeVisible();
  expect(await surface.evaluate((element) => element.getRootNode() instanceof ShadowRoot)).toBe(true);
  await changeToolTheme(page, surface);
  expect(await previewStyles(surface)).toEqual(before);
  await expectSamePicture(page, await previewPicture(surface), pictureBefore, testInfo);
  // Actions still return to the Host after the switch.
  await surface.getByRole("button", { name: "Open boarding pass" }).click();
  await expect(page.getByText(/flight\.open_pass returned to the host/)).toBeVisible();
});
