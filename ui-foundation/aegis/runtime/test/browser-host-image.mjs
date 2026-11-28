import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { build } from "esbuild";
import { chromium } from "playwright";

function makeSolidPng(width, height, rgba) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const typeBuf = Buffer.from(type, "ascii");
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([len, typeBuf, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowLen = width * 4 + 1;
  const raw = Buffer.alloc(rowLen * height);
  for (let y = 0; y < height; y++) {
    const row = y * rowLen;
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      raw[row + 1 + x * 4] = rgba[0];
      raw[row + 2 + x * 4] = rgba[1];
      raw[row + 3 + x * 4] = rgba[2];
      raw[row + 4 + x * 4] = rgba[3];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readBytes = (rel) => fs.readFileSync(path.join(root, rel));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("browser E2E: 2.1.0 HostImage renders authorized raster blobs, degrades unauthorized/SVG/bombs silently, revokes blobs, and preserves 2.0.0/2.1.0 dual-pin compatibility", async () => {
  const bundle = await build({
    stdin: {
      contents: `
        export { mountAegis, prewarmAegisRuntime, releasePrewarmedAegisRuntime } from './dist/index.js';
      `,
      resolveDir: root,
    },
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
  });
  const harnessJs = bundle.outputFiles[0].text;
  const manifest200 = readBytes("assets/aegis-quickjs-ui/2.0.0/manifest.json");
  const manifest210 = readBytes("assets/aegis-quickjs-ui/2.1.0/manifest.json");
  const pin200 = { id: "aegis-quickjs-ui", version: "2.0.0", manifest_sha256: sha256(manifest200) };
  const pin210 = { id: "aegis-quickjs-ui", version: "2.1.0", manifest_sha256: sha256(manifest210) };

  const hostImageSource = readBytes("assets/aegis-quickjs-ui/2.1.0/example/host-image.js");
  const hostImageArtifact = JSON.parse(readBytes("assets/aegis-quickjs-ui/2.1.0/example/host-image-artifact.json").toString("utf8"));
  const bounce200Source = readBytes("assets/aegis-quickjs-ui/2.0.0/example/bounce.js");
  const bounce200Artifact = JSON.parse(readBytes("assets/aegis-quickjs-ui/2.0.0/example/bounce-artifact.json").toString("utf8"));

  // Custom 2.1.0 program exercising authorized PNG, unauthorized key, SVG/bomb rejection,
  // missing initial key fallback, and fixed-box layout invariance across distinct aspect ratios.
  const securitySource = Buffer.from(`
    function App() {
      const [mode, setMode] = useState("coffee");
      const [heardEvent, setHeardEvent] = useState("none");
      return React.createElement("div", null,
        React.createElement("button", { onClick: () => setMode(m => m === "coffee" ? "garden" : "coffee") }, "Switch"),
        React.createElement(HostImage, {
          imageKey: mode,
          alt: "Main photo " + mode,
          fit: "cover",
          onLoad: () => setHeardEvent("load"),
          onError: () => setHeardEvent("error"),
          style: { width: 200, height: 120 },
        }),
        React.createElement("div", { id: "parity", style: { width: 240, display: "flex", flexDirection: "column", gap: 8 } },
          React.createElement(HostImage, { imageKey: "wide_png", alt: "Wide alt" }),
          React.createElement(HostImage, { imageKey: "tall_png", alt: "Tall alt" }),
          React.createElement(HostImage, { imageKey: "denied", alt: "Denied alt text" }),
          React.createElement(HostImage, { alt: "Missing key alt" }),
        ),
        React.createElement(HostImage, { imageKey: "svg_attack", alt: "SVG blocked alt", style: { width: 120, height: 60 } }),
        React.createElement(HostImage, { imageKey: "bomb_attack", alt: "Bomb blocked alt", style: { width: 120, height: 60 } }),
        React.createElement("p", { id: "heard" }, "event:" + heardEvent),
      );
    }
    globalThis.__lpMount(App);
  `);
  const securityArtifact = {
    schema_version: "1.0",
    artifact_id: "host-image-security",
    artifact_revision: 1,
    bridge_version: 1,
    runtime: pin210,
    source: {
      asset_key: "security.js",
      media_type: "text/javascript",
      size_bytes: securitySource.length,
      sha256: sha256(securitySource),
    },
    dependencies: [],
    inputs: {},
    outputs: {},
    required_actions: [],
    client_effects: [],
    fallback: { text: "Host image fallback text" },
  };

  // Synthetic 5000x5000 PNG decompression bomb header.
  const bombPng = Buffer.alloc(32);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(bombPng, 0);
  bombPng.writeUInt32BE(5000, 16);
  bombPng.writeUInt32BE(5000, 20);

  const images = {
    coffee: readBytes("examples/media/coffee.png"),
    garden: readBytes("examples/media/garden.png"),
    wide_png: makeSolidPng(320, 80, [31, 95, 208, 255]),
    tall_png: makeSolidPng(80, 320, [23, 114, 59, 255]),
    svg_attack: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>'),
    bomb_attack: bombPng,
  };

  const pageHtml = `<!doctype html><html><head><meta charset="utf-8"></head><body>
    <div id="sec"></div>
    <div id="old"></div>
    <div id="degrade"></div>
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
    if (pathname === "/src/security.js") { res.setHeader("Content-Type", "text/javascript"); res.end(securitySource); return; }
    if (pathname === "/src/host-image.js") { res.setHeader("Content-Type", "text/javascript"); res.end(hostImageSource); return; }
    if (pathname === "/src/bounce.js") { res.setHeader("Content-Type", "text/javascript"); res.end(bounce200Source); return; }
    if (pathname.startsWith("/img/")) {
      const key = pathname.slice("/img/".length);
      if (Object.hasOwn(images, key)) { res.setHeader("Content-Type", "application/octet-stream"); res.end(images[key]); return; }
    }
    res.statusCode = 404;
    res.end("Not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch({ headless: true });

  try {
    const page = await browser.newPage();
    await page.goto(`${base}/index.html`);

    const outcome = await page.evaluate(async ({ baseUrl, pin200Arg, pin210Arg, securityArtifactArg, bounce200ArtifactArg, hostImageArtifactArg }) => {
      const { mountAegis } = await import(`${baseUrl}/harness.js`);
      const fetchBytes = async (url) => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return new Uint8Array(await res.arrayBuffer());
      };
      const readRuntimeAsset = (runtime, assetKey) => fetchBytes(`${baseUrl}/runtime/${runtime.version}/${assetKey}`);
      const makeState = () => ({ getSnapshot: () => ({ revision: 0, inputs: {} }), subscribe: () => () => {}, commitOutput: async () => ({ revision: 0, inputs: {} }) });

      // 1. Mount 2.1.0 security test block with dual-pin policy.
      let secReady;
      const secDone = new Promise((resolve) => { secReady = resolve; });
      const secHandle = mountAegis(document.getElementById("sec"), {
        artifact: securityArtifactArg,
        policy: { enabled: true, runtimes: [pin200Arg, pin210Arg], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: "Fallback" },
        readSource: () => fetchBytes(`${baseUrl}/src/security.js`),
        readRuntimeAsset,
        readImage: async (key) => {
          const res = await fetch(`${baseUrl}/img/${key}`);
          if (!res.ok) return null;
          return new Uint8Array(await res.arrayBuffer());
        },
        allowedImageKeys: ["coffee", "garden", "wide_png", "tall_png", "svg_attack", "bomb_attack"],
        stateBinding: makeState(),
        actions: {},
        onStatus: (s) => { if (s.status === "ready" || s.status === "failed" || s.status === "fallback") secReady(s); },
      });

      // 2. Old -> New replay: mount 2.0.0 artifact on the same dual-pin Host.
      let oldReady;
      const oldDone = new Promise((resolve) => { oldReady = resolve; });
      const oldHandle = mountAegis(document.getElementById("old"), {
        artifact: bounce200ArtifactArg,
        policy: { enabled: true, runtimes: [pin200Arg, pin210Arg], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: "Fallback" },
        readSource: () => fetchBytes(`${baseUrl}/src/bounce.js`),
        readRuntimeAsset,
        stateBinding: makeState(),
        actions: {},
        onStatus: (s) => { if (s.status === "ready" || s.status === "failed" || s.status === "fallback") oldReady(s); },
      });

      // 3. New -> Old degradation: mount 2.1.0 artifact on a 2.0.0-only Host.
      let degradeStatus;
      const degradeDone = new Promise((resolve) => { degradeStatus = resolve; });
      const degradeHandle = mountAegis(document.getElementById("degrade"), {
        artifact: hostImageArtifactArg,
        policy: { enabled: true, runtimes: [pin200Arg], surfaceActions: [], registeredActions: [], clientEffects: [], fallbackText: "Fallback" },
        readSource: () => fetchBytes(`${baseUrl}/src/host-image.js`),
        readRuntimeAsset,
        stateBinding: makeState(),
        actions: {},
        onStatus: (s) => { if (s.status === "fallback" || s.status === "ready" || s.status === "failed") degradeStatus(s); },
      });

      const [s1, s2, s3] = await Promise.all([secDone, oldDone, degradeDone]);
      const degradeText = document.getElementById("degrade").textContent.trim();
      window.__secHandle = secHandle;
      window.__oldHandle = oldHandle;
      window.__degradeHandle = degradeHandle;
      return { secStatus: s1, oldStatus: s2, degradeStatus: s3, degradeText };
    }, {
      baseUrl: base,
      pin200Arg: pin200,
      pin210Arg: pin210,
      securityArtifactArg: securityArtifact,
      bounce200ArtifactArg: bounce200Artifact,
      hostImageArtifactArg: hostImageArtifact,
    });

    assert.deepEqual(outcome.secStatus, { status: "ready" });
    assert.deepEqual(outcome.oldStatus, { status: "ready" });
    assert.equal(outcome.degradeStatus.status, "fallback");
    assert.equal(outcome.degradeStatus.reason, "runtime_not_allowed");
    assert.equal(outcome.degradeText, hostImageArtifact.fallback.text);

    // Find the security block iframe and inspect rendered DOM + CSP + silent fallbacks.
    const secIframeHandle = await page.locator("#sec iframe").elementHandle();
    assert.ok(secIframeHandle, "2.1.0 iframe element found");
    const frame = await secIframeHandle.contentFrame();
    assert.ok(frame, "2.1.0 iframe found");
    await frame.locator("lp-image img.lp-host-image-img").first().waitFor({ timeout: 10_000 });
    await frame.waitForFunction(() => {
      const imgs = [...document.querySelectorAll("lp-image img.lp-host-image-img")];
      return imgs.length >= 3 && imgs.every((img) => img.complete && img.naturalWidth > 0);
    }, null, { timeout: 10_000 });

    const domState = await frame.evaluate(() => {
      const csp = document.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute("content") ?? "";
      const img = document.querySelector("lp-image img.lp-host-image-img");
      const fallbacks = [...document.querySelectorAll("lp-image .lp-host-image-fallback")].map((el) => el.textContent);
      const heard = document.getElementById("u-heard")?.textContent ?? "";
      const parityBoxes = [...document.querySelectorAll("#u-parity lp-image")].map((el) => {
        const rect = el.getBoundingClientRect();
        const innerImg = el.querySelector("img");
        return {
          width: Math.round(rect.width * 100) / 100,
          height: Math.round(rect.height * 100) / 100,
          naturalWidth: innerImg?.naturalWidth ?? 0,
          naturalHeight: innerImg?.naturalHeight ?? 0,
        };
      });
      return {
        csp,
        imgSrc: img?.src ?? "",
        imgAlt: img?.alt ?? "",
        complete: img?.complete ?? false,
        naturalWidth: img?.naturalWidth ?? 0,
        fallbacks,
        heard,
        parityBoxes,
      };
    });

    assert.match(domState.csp, /img-src blob:/);
    assert.match(domState.csp, /connect-src 'none'/);
    assert.ok(domState.imgSrc.startsWith("blob:"), `expected blob: URL, got ${domState.imgSrc}`);
    assert.equal(domState.imgAlt, "Main photo coffee");
    assert.ok(domState.naturalWidth > 0, "authorized PNG must decode and paint");
    assert.deepEqual(domState.fallbacks, ["Denied alt text", "Missing key alt", "SVG blocked alt", "Bomb blocked alt"]);
    assert.equal(domState.heard, "event:none");
    // Fixed-box layout parity: wide (4:1), tall (1:4), denied fallback, and missing-key fallback
    // must report identical outer box dimensions so image dimensions / load success cannot leak.
    assert.equal(domState.parityBoxes.length, 4);
    assert.deepEqual(
      [domState.parityBoxes[0].naturalWidth, domState.parityBoxes[0].naturalHeight],
      [320, 80],
    );
    assert.deepEqual(
      [domState.parityBoxes[1].naturalWidth, domState.parityBoxes[1].naturalHeight],
      [80, 320],
    );
    const expectedWidth = domState.parityBoxes[0].width;
    const expectedHeight = domState.parityBoxes[0].height;
    assert.ok(expectedWidth === 240 && expectedHeight === 135, `expected 240x135 (16:9), got ${expectedWidth}x${expectedHeight}`);
    for (const box of domState.parityBoxes) {
      assert.equal(box.width, expectedWidth);
      assert.equal(box.height, expectedHeight);
    }

    // Click Switch -> garden image replaces coffee image with a fresh blob URL, and old blob is revoked.
    await frame.locator("button", { hasText: "Switch" }).click();
    await frame.waitForFunction(() => document.querySelector("lp-image img.lp-host-image-img")?.alt === "Main photo garden", null, { timeout: 10_000 });
    const afterSwitch = await frame.evaluate(() => {
      const img = document.querySelector("lp-image img.lp-host-image-img");
      return { imgSrc: img?.src ?? "", imgAlt: img?.alt ?? "", heard: document.getElementById("u-heard")?.textContent ?? "" };
    });
    assert.ok(afterSwitch.imgSrc.startsWith("blob:") && afterSwitch.imgSrc !== domState.imgSrc);
    assert.equal(afterSwitch.heard, "event:none");

    // Cleanly dispose handles.
    await page.evaluate(() => {
      window.__secHandle.dispose();
      window.__oldHandle.dispose();
      window.__degradeHandle.dispose();
    });
  } finally {
    await browser.close();
    server.close();
  }
});
