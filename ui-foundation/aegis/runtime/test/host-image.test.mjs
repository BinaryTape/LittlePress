import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { parseAegisUiRuntimeManifest } from "@littlepress/ui-foundation-contracts/aegis-ui-runtime";
import {
  inspectHostImage, inspectExportPng, sanitizeExportPngFilename, prewarmAegisRuntime, releasePrewarmedAegisRuntime,
} from "../dist/index.js";
import { readHostImageBounded } from "../dist/web/images.js";
import { createProtocol, createCountingSink, ProtocolError } from "../src/ui/protocol.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readBytes = (rel) => new Uint8Array(fs.readFileSync(path.join(root, rel)));
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

const manifest200Bytes = readBytes("assets/aegis-quickjs-ui/2.0.0/manifest.json");
const manifest210Bytes = readBytes("assets/aegis-quickjs-ui/2.1.0/manifest.json");
const manifest210 = parseAegisUiRuntimeManifest(new TextDecoder().decode(manifest210Bytes));
const limits = manifest210.image_limits;
assert.ok(limits, "2.1.0 manifest must declare image_limits");

function makePngHeader(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function makeJpegHeader(width, height) {
  return new Uint8Array([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x01, 0x01, 0x11, 0x00,
    0xff, 0xd9,
  ]);
}

function makeWebpVp8l(width, height) {
  const bytes = new Uint8Array(30);
  bytes.set([0x52, 0x49, 0x46, 0x46], 0);
  bytes.set([0x57, 0x45, 0x42, 0x50], 8);
  bytes.set([0x56, 0x50, 0x38, 0x4c], 12);
  bytes[20] = 0x2f;
  const bits = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  bytes[21] = bits & 0xff;
  bytes[22] = (bits >>> 8) & 0xff;
  bytes[23] = (bits >>> 16) & 0xff;
  bytes[24] = (bits >>> 24) & 0xff;
  return bytes;
}

test("inspectHostImage accepts PNG/JPEG/WebP within manifest limits and rejects SVG and decompression bombs", () => {
  const coffee = readBytes("examples/media/coffee.png");
  const parsedPng = inspectHostImage(coffee, limits);
  assert.equal(parsedPng?.mediaType, "image/png");
  assert.ok(parsedPng.width > 0 && parsedPng.height > 0);

  assert.deepEqual(inspectHostImage(makeJpegHeader(640, 480), limits), { mediaType: "image/jpeg", width: 640, height: 480 });
  assert.deepEqual(inspectHostImage(makeWebpVp8l(320, 240), limits), { mediaType: "image/webp", width: 320, height: 240 });

  // Reject SVG, HTML, GIF, malformed headers, side overflow, pixel bomb and byte cap overflow.
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  assert.equal(inspectHostImage(svg, limits), null);
  assert.equal(inspectHostImage(new TextEncoder().encode("GIF89a\x01\x00\x01\x00"), limits), null);
  assert.equal(inspectHostImage(makePngHeader(limits.max_side + 1, 10), limits), null);
  assert.equal(inspectHostImage(makePngHeader(2500, 2500), limits), null); // 6.25 MP > 4 MP
  assert.equal(inspectHostImage(makePngHeader(0, 10), limits), null);
  const oversize = new Uint8Array(limits.max_bytes + 1);
  oversize.set(makePngHeader(16, 16), 0);
  assert.equal(inspectHostImage(oversize, limits), null);
});

test("protocol enforces opaque keys, rejects URLs/children/load events, and caps nodes and keys from manifest", () => {
  // Without imageLimits (2.0.0), lp-image is an unknown tag and degrades to an inert container.
  const sink200 = createCountingSink();
  const proto200 = createProtocol(sink200);
  proto200.applyAll([["c", 2, "lp-image"], ["i", 1, 2, 0]]);
  assert.equal(sink200.stats.tags["lp-image"], undefined);
  assert.ok(proto200.unsupported().some((u) => u.what === "tag:lp-image"));

  // With 2.1.0 imageLimits: valid keys accepted, URLs/paths/src/load/error/children rejected.
  const attrs = [];
  const sink210 = { ...createCountingSink(), attribute: (id, name, value) => attrs.push([id, name, value]) };
  const proto210 = createProtocol(sink210, undefined, limits);
  proto210.applyAll([
    ["c", 2, "lp-image"],
    ["a", 2, "image-key", "coffee"],
    ["a", 2, "alt", "Morning coffee"],
    ["a", 2, "fit", "cover"],
    ["a", 2, "src", "https://evil.example/a.png"],
    ["l", 2, "load", 1],
    ["l", 2, "error", 1],
    ["i", 1, 2, 0],
  ]);
  assert.deepEqual(proto210.imageKeys(), ["coffee"]);
  assert.ok(!attrs.some(([, name]) => name === "src"));
  assert.ok(proto210.unsupported().some((u) => u.what === "event:load"));
  assert.ok(proto210.unsupported().some((u) => u.what === "event:error"));

  // Reject URL/path in image-key.
  for (const badKey of ["https://example.com/a.png", "/data/hero.png", "../secret", "data:image/png;base64,AA=="]) {
    proto210.applyAll([["a", 2, "image-key", badKey]]);
  }
  assert.deepEqual(proto210.imageKeys(), ["coffee"]);

  // Reject guest children inside lp-image.
  assert.throws(() => proto210.applyAll([["c", 3, "span"], ["i", 2, 3, 0]]), (err) => err instanceof ProtocolError && err.code === "invalid_operation");

  // Enforce max_keys.
  const protoKeys = createProtocol(createCountingSink(), undefined, limits);
  const keyOps = [];
  for (let i = 0; i < limits.max_keys; i++) {
    keyOps.push(["c", 10 + i, "lp-image"], ["a", 10 + i, "image-key", `img_${i}`], ["i", 1, 10 + i, 0]);
  }
  protoKeys.applyAll(keyOps);
  assert.throws(
    () => protoKeys.applyAll([["c", 99, "lp-image"], ["a", 99, "image-key", "img_overflow"]]),
    (err) => err instanceof ProtocolError && err.code === "image_limit",
  );

  // Enforce max_nodes.
  const protoNodes = createProtocol(createCountingSink(), undefined, limits);
  const nodeOps = [];
  for (let i = 0; i < limits.max_nodes; i++) {
    nodeOps.push(["c", 100 + i, "lp-image"], ["a", 100 + i, "image-key", "shared"]);
  }
  protoNodes.applyAll(nodeOps);
  assert.throws(
    () => protoNodes.applyAll([["c", 999, "lp-image"]]),
    (err) => err instanceof ProtocolError && err.code === "image_limit",
  );
});

test("dual-pin prewarm isolates 2.0.0 and 2.1.0 caches by id + version + manifest_sha256", async () => {
  releasePrewarmedAegisRuntime();
  const ref200 = { id: "aegis-quickjs-ui", version: "2.0.0", manifest_sha256: sha256(manifest200Bytes) };
  const ref210 = { id: "aegis-quickjs-ui", version: "2.1.0", manifest_sha256: sha256(manifest210Bytes) };
  assert.notEqual(ref200.manifest_sha256, ref210.manifest_sha256);

  const reads = [];
  const readRuntimeAsset = async (runtime, assetKey) => {
    reads.push(`${runtime.version}/${assetKey}`);
    return readBytes(`assets/aegis-quickjs-ui/${runtime.version}/${assetKey}`);
  };
  try {
    assert.deepEqual(await prewarmAegisRuntime({ runtime: ref200, readRuntimeAsset }), { ok: true });
    assert.deepEqual(await prewarmAegisRuntime({ runtime: ref210, readRuntimeAsset }), { ok: true });
    const countAfterBoth = reads.length;
    // Second prewarm of either version hits its own isolated cache entry without reading again.
    assert.deepEqual(await prewarmAegisRuntime({ runtime: ref200, readRuntimeAsset }), { ok: true });
    assert.deepEqual(await prewarmAegisRuntime({ runtime: ref210, readRuntimeAsset }), { ok: true });
    assert.equal(reads.length, countAfterBoth);
  } finally {
    releasePrewarmedAegisRuntime();
  }
});

test("readHostImageBounded settles to null at deadline when an uncooperative reader ignores AbortSignal", async () => {
  let aborted = false;
  const uncooperativeReader = (_key, { signal }) => {
    signal.addEventListener("abort", () => { aborted = true; }, { once: true });
    // Intentionally never resolves even after abort.
    return new Promise(() => {});
  };
  const started = Date.now();
  const result = await readHostImageBounded(
    uncooperativeReader,
    "coffee",
    limits,
    new AbortController().signal,
    50,
  );
  const elapsed = Date.now() - started;
  assert.equal(result, null);
  assert.equal(aborted, true);
  assert.ok(elapsed < 2_000, `expected prompt timeout settlement, took ${elapsed}ms`);
});

test("inspectExportPng accepts only PNG within manifest limits and sanitizeExportPngFilename forces safe .png names", () => {
  const coffee = readBytes("examples/media/coffee.png");
  const parsed = inspectExportPng(coffee, limits);
  assert.equal(parsed?.mediaType, "image/png");
  assert.equal(inspectExportPng(makeJpegHeader(320, 200), limits), null);
  assert.equal(inspectExportPng(makeWebpVp8l(320, 200), limits), null);
  assert.equal(inspectExportPng(makePngHeader(4097, 10), limits), null);
  assert.equal(inspectExportPng(makePngHeader(2500, 2500), limits), null);

  assert.equal(sanitizeExportPngFilename("layered-sketch.png"), "layered-sketch.png");
  assert.equal(sanitizeExportPngFilename("layered-sketch.PNG"), "layered-sketch.png");
  assert.equal(sanitizeExportPngFilename("../secret/../../sketch.png"), "secret....sketch.png");
  assert.equal(sanitizeExportPngFilename("... .png"), "image.png");
  assert.equal(sanitizeExportPngFilename("画板\u202e导出"), "画板导出.png");
  assert.equal(sanitizeExportPngFilename("a".repeat(120)), `${"a".repeat(80)}.png`);
  assert.equal(sanitizeExportPngFilename(null), "image.png");
});

test("protocol enforces lp-canvas-export rules: 2.0.0 inert, 2.1.0 no children, no listeners, max 16 nodes", () => {
  const sink200 = createCountingSink();
  const proto200 = createProtocol(sink200);
  proto200.applyAll([["c", 2, "lp-canvas-export"], ["i", 1, 2, 0]]);
  assert.equal(sink200.stats.tags["lp-canvas-export"], undefined);
  assert.ok(proto200.unsupported().some((u) => u.what === "tag:lp-canvas-export"));

  const attrs = [];
  const sink210 = { ...createCountingSink(), attribute: (id, name, value) => attrs.push([id, name, value]) };
  const proto210 = createProtocol(sink210, undefined, limits);
  proto210.applyAll([
    ["c", 2, "lp-canvas-export"],
    ["a", 2, "target", "sketch"],
    ["a", 2, "filename", "layered-sketch.png"],
    ["a", 2, "label", "Export PNG"],
    ["a", 2, "variant", "primary"],
    ["l", 2, "click", 1],
    ["i", 1, 2, 0],
  ]);
  assert.ok(attrs.some(([, name, value]) => name === "target" && value === "u-sketch"));
  assert.equal(sink210.stats.listeners, 0);
  assert.ok(proto210.unsupported().some((u) => u.what === "event:lp-canvas-export click"));

  assert.throws(
    () => proto210.applyAll([["c", 3, "span"], ["i", 2, 3, 0]]),
    (err) => err instanceof ProtocolError && err.code === "invalid_operation",
  );

  const protoCap = createProtocol(createCountingSink(), undefined, limits);
  const ops = [];
  for (let i = 0; i < 16; i++) ops.push(["c", 10 + i, "lp-canvas-export"]);
  protoCap.applyAll(ops);
  assert.throws(
    () => protoCap.applyAll([["c", 99, "lp-canvas-export"]]),
    (err) => err instanceof ProtocolError && err.code === "node_limit",
  );
});
