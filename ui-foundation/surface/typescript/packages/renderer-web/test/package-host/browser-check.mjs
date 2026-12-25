import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { chromium } from "playwright";

const mime = { ".css": "text/css", ".html": "text/html", ".js": "text/javascript" };
const server = createServer(async (request, response) => {
  const path = resolve(process.cwd(), request.url === "/" ? "index.html" : request.url.slice(1));
  try {
    response.writeHead(200, { "content-type": mime[extname(path)] ?? "application/octet-stream" });
    response.end(await readFile(path));
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolveReady) => server.listen(0, "127.0.0.1", resolveReady));

// Headless Chromium hides scrollbars unless told otherwise; the bar is what this checks.
const browser = await chromium.launch({ headless: true, ignoreDefaultArgs: ["--hide-scrollbars"] });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.packageHostReady === true);
  await page.locator('[data-host-surface="widget"] .lp-metric-strip').waitFor();
  await page.locator('[data-host-surface="widget"] .lp-series-chart').waitFor();
  await page.locator('[data-host-surface="report"] .lp-comparison-table').waitFor();
  await page.locator('[data-host-surface="report"] .lp-step-flow').waitFor();
  // At a phone width the scroller draws a bar that takes up space. On macOS Chromium an
  // overlay bar takes none and stays invisible, which is what a standard scrollbar
  // property next to the ::-webkit-scrollbar rules produced.
  const wide = page.locator('[data-host-surface="wide"]');
  await wide.locator(".lp-comparison-table").waitFor();
  const scroller = await wide.locator(".lp-comparison-scroll").evaluate((element) => ({
    overflows: element.scrollWidth > element.clientWidth,
    bar: element.offsetHeight - element.clientHeight,
  }));
  assert.ok(scroller.overflows, "the four-column table is wider than 390px");
  assert.ok(scroller.bar >= 6, `the table scroller draws a visible bar (${scroller.bar}px)`);
  // Each cell shows its whole value: a clipped SKU reads as a different, complete number.
  const clipped = await wide.locator(".lp-comparison-table td").evaluateAll((cells) =>
    cells.filter((cell) => cell.scrollWidth > cell.clientWidth + 1).map((cell) => cell.textContent));
  assert.deepEqual(clipped, []);
  assert.match(await wide.innerText(), /9007199254741149/);

  // A whole report: what the page draws around the body, and a jump from its contents.
  const reportPage = page.locator('[data-host-surface="report-page"]');
  const reportTitle = reportPage.getByRole("heading", { level: 1, name: "Sales are up, profit is down" });
  await reportTitle.waitFor();
  assert.match(await reportPage.innerText(), /How did the shops do this week\?[^]*Profit is not split by shop\.[^]*\$132,600[^]*Shop tills \(sample data\)/);
  await reportPage.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Profit" }).click();
  assert.deepEqual(await page.evaluate(() => [document.activeElement.textContent, document.activeElement.closest("nav") === null]), ["Profit", true]);

  // On paper every tab is there under its label, the table shows all its columns, and a dark
  // surface has its theme's light text colour.
  const paper = page.locator('[data-host-surface="print"]');
  const table = paper.locator(".lp-comparison-table");
  const textColor = (locator) => locator.evaluate((element) => getComputedStyle(element).color);
  assert.equal(await table.isVisible(), false, "the second tab is hidden on screen");
  const darkText = await textColor(paper.locator("h2"));
  await page.emulateMedia({ media: "print" });
  assert.ok(await table.isVisible(), "the second tab is printed");
  assert.equal(await paper.getByRole("tablist").count(), 0, "the row of tabs is not");
  assert.deepEqual(await paper.locator(".lp-tab-panel").evaluateAll((panels) =>
    panels.map((panel) => getComputedStyle(panel, "::before").content)), ['"Monthly"', '"Yearly"']);
  assert.ok(await table.evaluate((element) => element.scrollWidth <= element.clientWidth), "the table fits the paper");
  assert.notEqual(await textColor(paper.locator("h2")), darkText);
  assert.equal(await textColor(paper.locator("h2")), await textColor(page.locator('[data-host-surface="widget"] .lp-heading').first()));
  assert.equal(await textColor(reportTitle), await textColor(paper.locator("h2")), "a dark report prints light");
  await page.emulateMedia({ media: "screen" });

  await page.getByRole("button", { name: "Open details" }).click();
  // React 18 regression: a calculation surface must survive an edit instead of unmounting.
  const quote = page.locator('[data-host-surface="quote"]');
  const quantity = quote.locator("input");
  await quantity.waitFor();
  assert.match(await quote.innerText(), /CNY 290\.00/, "ten units at CNY 29.00");
  await quantity.focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("42", { delay: 30 });
  await page.waitForTimeout(700);
  assert.equal(await quote.locator("input").count(), 1, "quantity field survives the edit");
  assert.match(await quote.innerText(), /CNY 1218\.00/, "the card recalculates instead of unmounting");

  const actions = await page.evaluate(() => window.hostActions);
  assert.equal(actions.length, 1);
  assert.equal(actions[0].name, "report.open");
  assert.equal(actions[0].itemId, "widget-7");
  assert.deepEqual(actions[0].payload, { document_id: "report-42" });
  assert.deepEqual(actions[0].metadata, { handler: "host", risk: "low", loadingBehavior: "component", invokesModel: false });
} finally {
  await browser.close();
  await new Promise((resolveClose) => server.close(resolveClose));
}
