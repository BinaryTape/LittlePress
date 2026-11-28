import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { chromium } from "playwright";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readBytes = (rel) => fs.readFileSync(path.join(root, rel));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("browser E2E: 2.1.0 CanvasExport hides without saver, exports two-layer + post-undo PNG on trusted/keyboard activation, blocks untrusted/pause/dispose races, and leaks zero events or outcomes to QuickJS", async () => {
  const bundle = await build({
    stdin: {
      contents: `export { mountAegis } from './dist/index.js';`,
      resolveDir: root,
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  const harnessJs = bundle.outputFiles[0].text;
  const manifest210 = readBytes("assets/aegis-quickjs-ui/2.1.0/manifest.json");
  const pin210 = { id: "aegis-quickjs-ui", version: "2.1.0", manifest_sha256: sha256(manifest210) };

  const programSource = Buffer.from(`
    function App() {
      const [layer2, setLayer2] = useState(true);
      const [heardClicks, setHeardClicks] = useState(0);
      useEffect(() => {
        const onWinClick = () => setHeardClicks(c => c + 1);
        window.addEventListener("click", onWinClick);
        return () => window.removeEventListener("click", onWinClick);
      }, []);
      function draw(ctx) {
        ctx.clearRect(0, 0, 200, 120);
        // Layer 1: blue horizontal stroke
        ctx.strokeStyle = "#17468f";
        ctx.lineWidth = 10;
        ctx.beginPath();
        ctx.moveTo(20, 40);
        ctx.lineTo(180, 40);
        ctx.stroke();
        // Layer 2: orange horizontal stroke (removable via Undo)
        if (layer2) {
          ctx.strokeStyle = "#ab431d";
          ctx.lineWidth = 10;
          ctx.beginPath();
          ctx.moveTo(20, 80);
          ctx.lineTo(180, 80);
          ctx.stroke();
        }
      }
      return React.createElement(Column, { gap: 8, onClick: () => setHeardClicks(c => c + 10) },
        React.createElement(Row, null,
          React.createElement(Button, { onClick: () => setLayer2(false) }, "Undo layer 2"),
          React.createElement(CanvasExport, {
            target: "sketch",
            filename: "../bad/layered-sketch.png",
            label: "Export PNG",
            onClick: () => setHeardClicks(c => c + 100),
          }),
        ),
        React.createElement(Canvas, {
          id: "sketch",
          width: 200,
          height: 120,
          draw,
          style: { background: "#f7f5f0" },
        }),
        React.createElement("p", { id: "clicks" }, "heard:" + heardClicks),
      );
    }
    globalThis.__lpMount(App);
  `);

  const artifact = {
    schema_version: "1.0",
    artifact_id: "canvas-export-e2e",
    artifact_revision: 1,
    bridge_version: 1,
    runtime: pin210,
    source: {
      asset_key: "sketch.js",
      media_type: "text/javascript",
      size_bytes: programSource.length,
      sha256: sha256(programSource),
    },
    dependencies: [],
    inputs: {},
    outputs: {},
    required_actions: [],
    client_effects: [],
    fallback: { text: "Canvas export fallback" },
  };

  const pageHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <div id="no-saver"></div>
    <div id="with-saver"></div>
    <div id="pause-race"></div>
    <div id="dispose-race"></div>
  </body></html>`;

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://127.0.0.1").pathname;
    if (pathname === "/index.html") { res.setHeader("Content-Type", "text/html"); res.end(pageHtml); return; }
    if (pathname === "/harness.js") { res.setHeader("Content-Type", "text/javascript"); res.end(harnessJs); return; }
    if (pathname.startsWith("/runtime/")) {
      const rel = pathname.slice("/runtime/".length);
      const file = path.join(root, "assets/aegis-quickjs-ui", rel);
      if (file.startsWith(path.join(root, "assets/aegis-quickjs-ui") + path.sep) && fs.existsSync(file)) {
        res.setHeader("Content-Type", file.endsWith(".html") ? "text/html" : file.endsWith(".json") ? "application/json" : "text/javascript");
        res.end(fs.readFileSync(file));
        return;
      }
    }
    if (pathname === "/src/sketch.js") { res.setHeader("Content-Type", "text/javascript"); res.end(programSource); return; }
    res.statusCode = 404;
    res.end("Not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage();
    await page.goto(`${base}/index.html`);

    await page.evaluate(async ({ baseUrl, pin, art }) => {
      const { mountAegis } = await import(`${baseUrl}/harness.js`);
      const fetchBytes = async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      };
      const readRuntimeAsset = (runtime, assetKey) => fetchBytes(`${baseUrl}/runtime/${runtime.version}/${assetKey}`);
      const makeState = () => ({ getSnapshot: () => ({ revision: 0, inputs: {} }), subscribe: () => () => {}, commitOutput: async () => ({ revision: 0, inputs: {} }) });
      const policy = { enabled: true, runtimes: [pin], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: "Fallback" };

      window.__saved = [];
      window.__pauseSaved = [];
      window.__disposeSaved = [];

      const mountOne = (id, saveImage) => new Promise((resolve) => {
        const handle = mountAegis(document.getElementById(id), {
          artifact: art,
          policy,
          readSource: () => fetchBytes(`${baseUrl}/src/sketch.js`),
          readRuntimeAsset,
          stateBinding: makeState(),
          actions: {},
          saveImage,
          onStatus: (s) => { if (s.status === "ready") resolve(handle); },
        });
      });

      window.__hNoSaver = await mountOne("no-saver", undefined);
      window.__hWithSaver = await mountOne("with-saver", (img) => {
        window.__saved.push({ filename: img.filename, mediaType: img.mediaType, bytes: Array.from(img.bytes) });
      });
      window.__hPause = await mountOne("pause-race", (img) => {
        window.__pauseSaved.push({ filename: img.filename, size: img.bytes.byteLength });
      });
      window.__hDispose = await mountOne("dispose-race", (img) => {
        window.__disposeSaved.push({ filename: img.filename, size: img.bytes.byteLength });
      });
    }, { baseUrl: base, pin: pin210, art: artifact });

    // 1. Without saveImage, <lp-canvas-export> must be hidden and render no button.
    const noSaverFrame = await (await page.locator("#no-saver iframe").elementHandle()).contentFrame();
    const noSaverState = await noSaverFrame.evaluate(() => {
      const el = document.querySelector("lp-canvas-export");
      return {
        exists: Boolean(el),
        hidden: el?.hidden ?? false,
        buttonCount: el?.querySelectorAll("button").length ?? -1,
      };
    });
    assert.deepEqual(noSaverState, { exists: true, hidden: true, buttonCount: 0 });

    // 2. With saveImage: synthetic untrusted click must NOT export; trusted click & keyboard Enter MUST export.
    const withSaverFrame = await (await page.locator("#with-saver iframe").elementHandle()).contentFrame();
    const exportBtn = withSaverFrame.locator("lp-canvas-export button", { hasText: "Export PNG" });
    await exportBtn.waitFor({ state: "visible", timeout: 10_000 });

    await withSaverFrame.evaluate(() => {
      document.querySelector("lp-canvas-export button").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    await page.waitForTimeout(150);
    assert.equal(await page.evaluate(() => window.__saved.length), 0, "untrusted synthetic click must not trigger save");

    // Trusted click exports both layers and leaks zero clicks to QuickJS.
    await exportBtn.click();
    await page.waitForFunction(() => window.__saved.length === 1, null, { timeout: 10_000 });
    const firstHeard = await withSaverFrame.locator("#u-clicks").textContent();
    assert.equal(firstHeard, "heard:0", "QuickJS must never observe clicks on CanvasExport");

    // Inspect decoded PNG pixels of export #1 (must contain background, blue layer 1, and orange layer 2).
    const firstExport = await page.evaluate(async () => {
      const item = window.__saved[0];
      const bytes = new Uint8Array(item.bytes);
      const blob = new Blob([bytes], { type: "image/png" });
      const bmp = await createImageBitmap(blob);
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      const sample = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
      const sx = bmp.width / 200, sy = bmp.height / 120;
      return {
        filename: item.filename,
        mediaType: item.mediaType,
        magic: Array.from(bytes.slice(0, 8)),
        width: bmp.width,
        height: bmp.height,
        bgPixel: sample(Math.round(10 * sx), Math.round(10 * sy)),
        layer1Pixel: sample(Math.round(100 * sx), Math.round(40 * sy)),
        layer2Pixel: sample(Math.round(100 * sx), Math.round(80 * sy)),
      };
    });
    assert.equal(firstExport.filename, "badlayered-sketch.png");
    assert.equal(firstExport.mediaType, "image/png");
    assert.deepEqual(firstExport.magic, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.ok(firstExport.width >= 200 && firstExport.height >= 120);
    assert.equal(firstExport.bgPixel[3], 255, "solid canvas background should be composited");
    assert.ok(firstExport.layer1Pixel[2] > 100 && firstExport.layer1Pixel[0] < 60, `expected blue layer 1 stroke, got ${firstExport.layer1Pixel}`);
    assert.ok(firstExport.layer2Pixel[0] > 140 && firstExport.layer2Pixel[2] < 60, `expected orange layer 2 stroke, got ${firstExport.layer2Pixel}`);

    // Undo layer 2, wait past 400ms cooldown, Tab from Undo to Export PNG, activate via Enter,
    // and verify keyboard focus remains on the Export PNG button after export finishes!
    const undoBtn = withSaverFrame.locator("button", { hasText: "Undo layer 2" });
    await undoBtn.click();
    await page.waitForTimeout(500);
    await undoBtn.focus();
    await page.keyboard.press("Tab");
    const focusedBefore = await withSaverFrame.evaluate(() => ({
      tag: document.activeElement?.tagName ?? "",
      text: document.activeElement?.textContent ?? "",
    }));
    assert.deepEqual(focusedBefore, { tag: "BUTTON", text: "Export PNG" }, "Tab from Undo should land on Export PNG");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => window.__saved.length === 2, null, { timeout: 10_000 });
    await page.waitForTimeout(100);
    const focusedAfter = await withSaverFrame.evaluate(() => {
      const btn = document.querySelector("lp-canvas-export button");
      return {
        isSameButton: document.activeElement === btn,
        tag: document.activeElement?.tagName ?? "",
        ariaBusy: btn?.getAttribute("aria-busy"),
        ariaDisabled: btn?.getAttribute("aria-disabled"),
      };
    });
    assert.deepEqual(focusedAfter, {
      isSameButton: true,
      tag: "BUTTON",
      ariaBusy: null,
      ariaDisabled: null,
    }, "Keyboard focus must remain on Export PNG after export completes");
    const secondExport = await page.evaluate(async () => {
      const item = window.__saved[1];
      const bmp = await createImageBitmap(new Blob([new Uint8Array(item.bytes)], { type: "image/png" }));
      const c = document.createElement("canvas");
      c.width = bmp.width;
      c.height = bmp.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      const sx = bmp.width / 200, sy = bmp.height / 120;
      const sample = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
      return {
        layer1Pixel: sample(Math.round(100 * sx), Math.round(40 * sy)),
        layer2Pixel: sample(Math.round(100 * sx), Math.round(80 * sy)),
      };
    });
    assert.ok(secondExport.layer1Pixel[2] > 100 && secondExport.layer1Pixel[0] < 60, "layer 1 must remain after undo");
    assert.ok(secondExport.layer2Pixel[0] > 230 && secondExport.layer2Pixel[1] > 230 && secondExport.layer2Pixel[2] > 220,
      `layer 2 stroke must be gone (paper background) after undo, got ${secondExport.layer2Pixel}`);

    // 3. Pause + quick resume occurring mid-encoding must drop the stale export.
    const pauseFrame = await (await page.locator("#pause-race iframe").elementHandle()).contentFrame();
    await pauseFrame.evaluate(() => {
      const orig = HTMLCanvasElement.prototype.toBlob;
      window.__releaseBlob = null;
      HTMLCanvasElement.prototype.toBlob = function (cb, type, quality) {
        orig.call(this, (blob) => { window.__releaseBlob = () => cb(blob); }, type, quality);
      };
    });
    await pauseFrame.locator("lp-canvas-export button").click();
    await pauseFrame.waitForFunction(() => typeof window.__releaseBlob === "function", null, { timeout: 5_000 });
    await page.evaluate(() => {
      window.__hPause.pause();
      window.__hPause.resume();
    });
    await page.waitForTimeout(100);
    await pauseFrame.evaluate(() => window.__releaseBlob());
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.__pauseSaved.length), 0, "export interrupted by pause must be dropped");

    // 4. Dispose occurring mid-encoding must drop the stale export.
    const disposeFrame = await (await page.locator("#dispose-race iframe").elementHandle()).contentFrame();
    await disposeFrame.evaluate(() => {
      const orig = HTMLCanvasElement.prototype.toBlob;
      window.__releaseBlob = null;
      HTMLCanvasElement.prototype.toBlob = function (cb, type, quality) {
        orig.call(this, (blob) => { window.__releaseBlob = () => cb(blob); }, type, quality);
      };
    });
    await disposeFrame.locator("lp-canvas-export button").click();
    await disposeFrame.waitForFunction(() => typeof window.__releaseBlob === "function", null, { timeout: 5_000 });
    await page.evaluate(() => window.__hDispose.dispose());
    await page.waitForTimeout(200);
    assert.equal(await page.evaluate(() => window.__disposeSaved.length), 0, "export interrupted by dispose must be dropped");

    await page.evaluate(() => {
      window.__hNoSaver.dispose();
      window.__hWithSaver.dispose();
      window.__hPause.dispose();
    });

    // 5. High-DPR (2x) wide canvas (3500x120 -> 7000x240 backing store > 4096 max_side) must
    // downscale proportionally within image_limits before encoding so Host validation succeeds.
    const wideSource = Buffer.from(`
      function App() {
        function draw(ctx) {
          ctx.clearRect(0, 0, 3500, 120);
          ctx.fillStyle = "#17468f";
          ctx.fillRect(0, 30, 3500, 60);
        }
        return React.createElement(Column, { gap: 8 },
          React.createElement(CanvasExport, { target: "wide", filename: "wide-strip.png", label: "Export wide" }),
          React.createElement(Canvas, { id: "wide", width: 3500, height: 120, draw, style: { width: "100%", height: "120px", background: "#f7f5f0" } }),
        );
      }
      globalThis.__lpMount(App);
    `);
    const wideArtifact = {
      ...artifact,
      artifact_id: "canvas-export-wide-e2e",
      source: {
        asset_key: "wide.js",
        media_type: "text/javascript",
        size_bytes: wideSource.length,
        sha256: sha256(wideSource),
      },
    };
    const wideCtx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
    try {
      const widePage = await wideCtx.newPage();
      await widePage.route(`${base}/src/wide.js`, (route) =>
        route.fulfill({ status: 200, contentType: "text/javascript", body: wideSource }),
      );
      await widePage.goto(`${base}/index.html`);
      await widePage.evaluate(async ({ baseUrl, pin, art }) => {
        const { mountAegis } = await import(`${baseUrl}/harness.js`);
        const fetchBytes = async (url) => {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return new Uint8Array(await res.arrayBuffer());
        };
        const policy = { enabled: true, runtimes: [pin], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: "Fallback" };
        window.__wideSaved = [];
        await new Promise((resolve) => {
          window.__hWide = mountAegis(document.getElementById("with-saver"), {
            artifact: art,
            policy,
            readSource: () => fetchBytes(`${baseUrl}/src/wide.js`),
            readRuntimeAsset: (runtime, assetKey) => fetchBytes(`${baseUrl}/runtime/${runtime.version}/${assetKey}`),
            stateBinding: { getSnapshot: () => ({ revision: 0, inputs: {} }), subscribe: () => () => {}, commitOutput: async () => ({ revision: 0, inputs: {} }) },
            actions: {},
            saveImage: (img) => { window.__wideSaved.push({ filename: img.filename, mediaType: img.mediaType, bytes: Array.from(img.bytes) }); },
            onStatus: (s) => { if (s.status === "ready") resolve(); },
          });
        });
      }, { baseUrl: base, pin: pin210, art: wideArtifact });

      const wideFrame = await (await widePage.locator("#with-saver iframe").elementHandle()).contentFrame();
      const backing = await wideFrame.evaluate(() => {
        const c = document.querySelector("canvas#u-wide");
        return { width: c?.width ?? 0, height: c?.height ?? 0, dpr: window.devicePixelRatio };
      });
      assert.equal(backing.dpr, 2);
      assert.ok(backing.width > 4096, `Expected 2x backing canvas > 4096 wide, got ${backing.width}`);
      await wideFrame.locator("lp-canvas-export button", { hasText: "Export wide" }).click();
      await widePage.waitForFunction(() => window.__wideSaved.length === 1, null, { timeout: 10_000 });
      const wideResult = await widePage.evaluate(async () => {
        const item = window.__wideSaved[0];
        const bmp = await createImageBitmap(new Blob([new Uint8Array(item.bytes)], { type: "image/png" }));
        const c = document.createElement("canvas");
        c.width = bmp.width;
        c.height = bmp.height;
        const ctx = c.getContext("2d");
        ctx.drawImage(bmp, 0, 0);
        const mid = Array.from(ctx.getImageData(Math.floor(bmp.width / 2), Math.floor(bmp.height / 2), 1, 1).data);
        const corner = Array.from(ctx.getImageData(0, 0, 1, 1).data);
        return { filename: item.filename, width: bmp.width, height: bmp.height, mid, corner };
      });
      assert.equal(wideResult.filename, "wide-strip.png");
      assert.equal(wideResult.width, 4096, `Expected downscaled width 4096, got ${wideResult.width}`);
      assert.ok(wideResult.height >= 135 && wideResult.height <= 145, `Expected proportional height ~140, got ${wideResult.height}`);
      assert.equal(wideResult.corner[3], 255, "Wide export background must remain opaque");
      assert.ok(wideResult.mid[2] > 100 && wideResult.mid[0] < 60, `Expected blue wide strip in center, got ${wideResult.mid}`);
      await widePage.evaluate(() => window.__hWide.dispose());
    } finally {
      await wideCtx.close();
    }
  } finally {
    await browser.close();
    server.close();
  }
});
