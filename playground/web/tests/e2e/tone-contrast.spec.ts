import { expect, test, type Locator, type Page } from "@playwright/test";

// Every tone colour a surface draws, in a basic sample and a sample with a comparison table,
// through the same complete public renderer in light, dark and system-dark surfaces. Words and icons straight on the surface use the
// tone's -text colour, which dark mode lightens; a chip or a table status label is a light pill in
// every mode. No backend or model is involved. Measured on 2026-10-10 before this rule: a danger
// chip read 1.53:1 in dark, tone icons 1.2–2.6:1, and a hovered danger button and
// a danger table label 1.53:1.
async function openHost(page: Page, styles: "foundation" | "atlas") {
  await page.route(url => url.pathname === "/tone-contrast-host", route => route.fulfill({
    contentType: "text/html",
    // The doctype matters: without it the page is in quirks mode, where tables do not inherit colour.
    body: `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"/></head><body><div id="root"></div><script type="module">
      import RefreshRuntime from "/@react-refresh";
      RefreshRuntime.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => type => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      await import("/tests/fixtures/tone-contrast-host.tsx");
    </script></body></html>`,
  }));
  await page.goto(`/tone-contrast-host?styles=${styles}`);
  await expect(page.locator(".lp-btn.danger")).toHaveCount(3);
}

/** WCAG contrast of an element's colour (words, or an icon's strokes) against what is behind it, layers composited. */
const contrast = (element: Locator) => element.evaluate(node => {
  const parse = (text: string) => {
    const numbers = (text.match(/-?[\d.]+/g) ?? []).map(Number);
    const scale = text.startsWith("color(") ? 255 : 1;
    return { rgb: numbers.slice(0, 3).map(value => value * scale), alpha: numbers[3] ?? 1 };
  };
  const over = (top: { rgb: number[]; alpha: number }, below: number[]) =>
    top.rgb.map((value, index) => value * top.alpha + below[index] * (1 - top.alpha));
  const layers = [];
  for (let current: Element | null = node; current; current = current.parentElement) {
    const layer = parse(getComputedStyle(current).backgroundColor);
    layers.push(layer);
    if (layer.alpha >= 1) break;
  }
  const background = layers.reverse().reduce((below, layer) => over(layer, below), [255, 255, 255]);
  const words = over(parse(getComputedStyle(node).color), background);
  const luminance = (rgb: number[]) => {
    const [r, g, b] = rgb.map(value => value / 255).map(value => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [light, dark] = [luminance(words), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
});

const colour = (element: Locator) => element.evaluate(node => getComputedStyle(node).color);

// The colour of words and icons on the surface, as the visual contract lists them.
const words = {
  light: { info: "rgb(23, 74, 145)", positive: "rgb(23, 91, 55)", warning: "rgb(117, 64, 6)", danger: "rgb(143, 27, 19)" },
  dark: { info: "rgb(168, 199, 250)", positive: "rgb(143, 214, 176)", warning: "rgb(246, 189, 114)", danger: "rgb(255, 180, 171)" },
};

for (const styles of ["foundation", "atlas"] as const) {
  for (const width of [360, 1440]) {
    test(`with the ${styles} sample every tone colour reads in light, dark and system dark at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
      await openHost(page, styles);
      // Before the checks, so a run without the fix leaves the picture too.
      await page.screenshot({ path: `../../build/tone-contrast/${styles}-${width}.png`, fullPage: true, animations: "disabled" });
      for (const mode of ["light", "dark", "system"] as const) {
        const surface = page.locator(`[data-host-mode="${mode}"]`);
        await expect(surface.locator(".a2ui-surface")).toHaveAttribute("data-mode", mode);
        const expected = words[mode === "light" ? "light" : "dark"];
        for (const tone of ["info", "positive", "warning", "danger"] as const) {
          const icons = await surface.locator(`.lp-icon-slot[data-tone="${tone}"]`).all();
          expect(icons, `${mode} ${tone} icons on the page and on a tonal card`).toHaveLength(2);
          for (const icon of icons) {
            expect(await colour(icon), `${mode} ${tone} icon`).toBe(expected[tone]);
            // 3:1 is the WCAG minimum for an icon that carries meaning.
            expect(await contrast(icon), `${mode} ${tone} icon`).toBeGreaterThanOrEqual(3);
          }
          // Pills keep their light background in every mode; 4.5:1 for their 12 px words.
          expect(await contrast(surface.locator(`.lp-chip.${tone}`)), `${mode} ${tone} chip`).toBeGreaterThanOrEqual(4.5);
          if (styles === "atlas") {
            const label = surface.locator(`.lp-comparison-tone[data-tone="${tone}"]`);
            expect(await contrast(label), `${mode} ${tone} table label`).toBeGreaterThanOrEqual(4.5);
          }
        }
        expect(await contrast(surface.locator(".lp-field-error")), `${mode} field error`).toBeGreaterThanOrEqual(4.5);
        expect(await contrast(surface.locator(".lp-field-label span[aria-hidden]")), `${mode} required mark`).toBeGreaterThanOrEqual(4.5);
        const button = surface.locator(".lp-btn.danger");
        expect(await colour(button), `${mode} danger button`).toBe(expected.danger);
        expect(await contrast(button.locator("span")), `${mode} danger button`).toBeGreaterThanOrEqual(4.5);
        await button.hover();
        await expect.poll(() => button.evaluate(node => node.matches(":hover"))).toBe(true);
        // The hover background lands on a later frame.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        expect(await contrast(button.locator("span")), `${mode} hovered danger button`).toBeGreaterThanOrEqual(4.5);
        await page.mouse.move(0, 0);
      }
    });
  }
}
