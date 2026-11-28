import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const output = await build({
  entryPoints: [fileURLToPath(new URL("fixtures/m3-renderer-host.jsx", import.meta.url))],
  bundle: true, write: false, format: "esm", outdir: "m3-browser-host", entryNames: "app",
  // Linked renderer workspaces must use the same React as this consumer.
  alias: {
    react: dirname(require.resolve("react/package.json")),
    "react-dom": dirname(require.resolve("react-dom/package.json")),
  },
});
const assets = new Map(output.outputFiles.map((file) => [`/${basename(file.path)}`, file.text]));

/** Return the actual public renderer callbacks, without reconstructing their payloads. */
export async function tapEveryAction(artifact) {
  const server = createServer((request, response) => {
    if (request.url === "/") {
      response.writeHead(200, { "content-type": "text/html" }).end(
        '<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>',
      );
    } else if (assets.has(request.url)) {
      response.writeHead(200, { "content-type": request.url.endsWith(".css") ? "text/css" : "text/javascript" }).end(assets.get(request.url));
    } else response.writeHead(404).end();
  });
  let browser;
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.m3Ready === true);
    await page.evaluate((value) => window.m3Render(value), artifact);
    await page.locator(".a2ui-surface").waitFor();
    const buttons = await page.getByRole("button").all();
    assert.ok(buttons.length > 0, "the offline artifact must display actual action buttons");
    for (const button of buttons) await button.click();
    const actions = await page.evaluate(() => window.m3Actions);
    assert.deepEqual(errors, [], "the public renderer must mount and handle clicks without errors");
    assert.equal(actions.length, buttons.length, "each visible button must invoke the public actionHandler.execute once");
    for (const action of actions) assert.equal(action.kind, "event");
    return actions;
  } finally {
    await browser?.close();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
}
