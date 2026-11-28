import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { nativeSurfacePayload, requestNativePreview } from "../src/playground/nativePreviewApi.ts";
import { artifact, surface } from "./native-preview-fixture.mjs";
import { NativePreviewCache } from "../src/playground/nativePreviewCache.ts";
const signal = new AbortController().signal;
const headers = {
  "Content-Type": "image/png", "X-LittlePress-Preview-Width": "1280",
  "X-LittlePress-Preview-Height": "2856", "X-LittlePress-Preview-Diagnostics": "[]",
  "X-LittlePress-Preview-Density": "3",
};

test("every committed Widget and Report preset carries a valid native preview artifact", () => {
  const catalog = (kind) => JSON.parse(readFileSync(new URL(`../public/presets/${kind}/catalog.json`, import.meta.url)));
  for (const entry of catalog("chat-widget").entries) {
    const pinned = nativeSurfacePayload(entry.artifact);
    assert.deepEqual(pinned.messages, entry.artifact.messages, entry.scenarioId);
  }
  for (const entry of catalog("report").entries) {
    assert.ok(nativeSurfacePayload(entry.result.document.body), entry.scenarioId);
  }
});

test("only the complete artifact is forwarded, not the request or trace", async () => {
  assert.deepEqual(nativeSurfacePayload(artifact), artifact);
  assert.throws(() => nativeSurfacePayload({ a2ui: { protocol: artifact.protocol, messages: artifact.messages } }), /pinned SurfaceArtifact/);
  assert.throws(() => nativeSurfacePayload({ surface_artifact: artifact }), /pinned SurfaceArtifact/);
  let sent;
  const result = await requestNativePreview("compose", artifact, signal, async (url, init) => {
    assert.ok(url.endsWith("/api/preview/compose/render"));
    assert.equal(init.signal, signal);
    sent = JSON.parse(init.body);
    return new Response("mock-png", { headers });
  });
  assert.deepEqual(sent, { surface: artifact, device_profile: "pixel-10-pro" });
  assert.equal(result.width, 1280);
  assert.equal(result.height, 2856);
  assert.equal(result.density, 3);
});

// Android Studio lists Pixel 11 Pro Fold at 390 dpi, so the screens are about 443 and 852 dp wide.
for (const [profile, width, height, widthDp] of [
  ["pixel-11-pro-fold-folded", 1080, 2342, 443],
  ["pixel-11-pro-fold-unfolded", 2076, 2152, 852],
]) {
  const foldHeaders = { ...headers, "X-LittlePress-Preview-Width": String(width), "X-LittlePress-Preview-Height": String(height) };
  test(`${profile} keeps its official pixel canvas at Android Studio's 390 dpi`, async () => {
    let sent;
    const result = await requestNativePreview("compose", surface, signal, async (_url, init) => {
      sent = JSON.parse(init.body);
      return new Response("mock-png", { headers: { ...foldHeaders, "X-LittlePress-Preview-Density": "2.4375" } });
    }, "device", profile);
    assert.deepEqual(sent, { surface: artifact, device_profile: profile });
    assert.deepEqual([result.width, result.height, result.density], [width, height, 2.4375]);
    assert.equal(Math.round(result.width / result.density), widthDp);
  });

  test(`${profile} at the Pixel 10 Pro's 3x cannot become a preview`, async () => {
    await assert.rejects(requestNativePreview("compose", surface, signal, async () =>
      new Response("mock-png", { headers: { ...foldHeaders, "X-LittlePress-Preview-Density": "3" } }), "device", profile), /unexpected image dimensions/);
  });
}

test("offline errors stay actionable", async () => {
  await assert.rejects(requestNativePreview("compose", surface, signal, async () => new Response(
    JSON.stringify({ detail: "Start the JVM preview worker." }),
    { status: 503, headers: { "Content-Type": "application/json" } },
  )), /503.*Start the JVM/);
});

test("a Compose preview the launcher did not start for want of an Android SDK is named as such", async () => {
  const off = (errorType) => async () => new Response(
    JSON.stringify({ detail: "No Android SDK was found on this computer.", error_type: errorType }),
    { status: 503, headers: { "Content-Type": "application/json" } },
  );
  await assert.rejects(requestNativePreview("compose", surface, signal, off("android_sdk_missing")),
    (error) => error.reason === "androidSdkMissing" && /No Android SDK/.test(error.detail));
  await assert.rejects(requestNativePreview("compose", surface, signal, off("preview_not_started")),
    (error) => error.reason === "notStarted");
  await assert.rejects(requestNativePreview("compose", surface, signal, off("preview_building")),
    (error) => error.reason === "building");
  await assert.rejects(requestNativePreview("compose", surface, signal, off("preview_starting")),
    (error) => error.reason === "starting");
  await assert.rejects(requestNativePreview("compose", surface, signal, off("preview_off")), (error) => error.reason === "http");
});

for (const [name, changedHeaders, body] of [
  ["mime", { "Content-Type": "text/html" }, "html"],
  ["width", { "X-LittlePress-Preview-Width": "0" }, "png"],
  ["height", { "X-LittlePress-Preview-Height": "4801" }, "png"],
  ["density", { "X-LittlePress-Preview-Density": "NaN" }, "png"],
  ["diagnostics", { "X-LittlePress-Preview-Diagnostics": '{"score":1}' }, "png"],
  ["empty", {}, ""],
]) {
  test(`invalid ${name} response cannot become a preview`, async () => {
    await assert.rejects(requestNativePreview("compose", surface, signal, async () =>
      new Response(body, { headers: { ...headers, ...changedHeaders } })));
  });
}

test("cancellation is forwarded, never converted to a fake success", async () => {
  await assert.rejects(requestNativePreview("compose", surface, signal, async () => {
    throw new DOMException("cancelled", "AbortError");
  }), { name: "AbortError" });
});

test("cancelling during the health probe still rejects as cancellation", { timeout: 1000 }, async () => {
  const controller = new AbortController();
  let healthStarted;
  const started = new Promise((resolve) => { healthStarted = resolve; });
  const preview = requestNativePreview("compose", surface, controller.signal, async (url, init) => {
    if (!url.endsWith("/health")) throw new TypeError("Failed to fetch");
    healthStarted();
    return new Promise((_resolve, reject) => {
      init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
  });
  const cancelled = assert.rejects(preview, { name: "AbortError" });
  await started;
  controller.abort();
  await cancelled;
});

test("a timed-out health probe releases the next real preview in the queue", { timeout: 1000 }, async () => {
  let posts = 0;
  let release;
  const fetcher = async (url, init) => {
    if (url.endsWith("/health")) return new Promise((resolve, reject) => {
      release = () => resolve(new Response("ok"));
      init.signal?.addEventListener("abort", () => reject(init.signal.reason), { once: true });
    });
    if (++posts === 1) throw new TypeError("Failed to fetch");
    return new Response("png", { headers });
  };
  const cache = new NativePreviewCache((renderer, input, workerSignal, _fetcher, layout, profile) =>
    requestNativePreview(renderer, input, AbortSignal.any([workerSignal, AbortSignal.timeout(25)]), fetcher, layout, profile));
  const first = cache.load("compose", artifact, new AbortController().signal).catch((error) => error.name);
  const next = cache.load("compose", { ...artifact, artifact_id: "next_preview" }, new AbortController().signal);
  try {
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(posts, 2, "the worker deadline must release the same-platform queue");
    assert.equal(await first, "TimeoutError");
    assert.equal((await next).blob.size, 3);
  } finally {
    release?.();
    await Promise.allSettled([first, next]);
  }
});

const pageHeaders = {
  "Content-Type": "image/png", "X-LittlePress-Preview-Width": "790",
  "X-LittlePress-Preview-Height": "6281", "X-LittlePress-Preview-Diagnostics": "[]",
  "X-LittlePress-Preview-Density": "2", "X-LittlePress-Preview-Content-Height": "3140.5",
};

test("a full page asks for the phone width at 2x, never a device profile", async () => {
  // The phone width minus the 16 dp / pt screen margin on each side.
  for (const [renderer, width] of [["compose", { width_dp: 395 }], ["swiftui", { width_pt: 370 }]]) {
    let sent;
    const pixels = Object.values(width)[0] * 2;
    const image = await requestNativePreview(renderer, surface, signal, async (_url, init) => {
      sent = JSON.parse(init.body);
      return new Response("mock-png", { headers: { ...pageHeaders, "X-LittlePress-Preview-Width": String(pixels) } });
    }, "page");
    assert.deepEqual(sent, { surface: artifact, ...width, fit_content: true });
    assert.deepEqual([image.width, image.height, image.density, image.contentHeight], [pixels, 6281, 2, 3140.5]);
  }
});

test("a page above 4000 dp is cut there and still shown", async () => {
  const image = await requestNativePreview("compose", surface, signal, async () => new Response("mock-png", { headers: {
    ...pageHeaders, "X-LittlePress-Preview-Height": "8000", "X-LittlePress-Preview-Content-Height": "5200",
  } }), "page");
  assert.equal(image.height, 8000);
  assert.equal(image.contentHeight, 5200);
});

test("fold report widths use the same rounded screen width minus two 16 dp margins", async () => {
  for (const [profile, width] of [["pixel-11-pro-fold-folded", 411], ["pixel-11-pro-fold-unfolded", 820]]) {
    let sent;
    await requestNativePreview("compose", surface, signal, async (_url, init) => {
      sent = JSON.parse(init.body);
      return new Response("mock-png", { headers: { ...pageHeaders, "X-LittlePress-Preview-Width": String(width * 2) } });
    }, "page", profile);
    assert.deepEqual(sent, { surface: artifact, width_dp: width, fit_content: true });
  }
});

for (const [name, changedHeaders] of [
  ["missing content height", { "X-LittlePress-Preview-Content-Height": undefined }],
  ["invalid content height", { "X-LittlePress-Preview-Content-Height": "tall" }],
  ["image shorter than its content", { "X-LittlePress-Preview-Height": "2856" }],
  ["phone density", { "X-LittlePress-Preview-Density": "3" }],
  ["device width", { "X-LittlePress-Preview-Width": "1280" }],
  ["taller than the cap", { "X-LittlePress-Preview-Height": "8002", "X-LittlePress-Preview-Content-Height": "4001" }],
]) {
  test(`a full page with ${name} cannot become a preview`, async () => {
    const changed = Object.fromEntries(Object.entries({ ...pageHeaders, ...changedHeaders }).filter(([, value]) => value !== undefined));
    await assert.rejects(requestNativePreview("compose", surface, signal, async () => new Response("png", { headers: changed }), "page"), /unexpected image dimensions/);
  });
}
