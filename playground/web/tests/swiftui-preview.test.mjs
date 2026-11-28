import test from "node:test";
import assert from "node:assert/strict";
import { requestNativePreview, swiftuiPreviewAccess, swiftuiPreviewAvailable } from "../src/playground/nativePreviewApi.ts";
import { artifact, surface } from "./native-preview-fixture.mjs";

const signal = new AbortController().signal;
const headers = {
  "Content-Type": "image/png", "X-LittlePress-Preview-Width": "1206",
  "X-LittlePress-Preview-Height": "2622", "X-LittlePress-Preview-Density": "3",
  "X-LittlePress-Preview-Diagnostics": '["Catalyst iPad idiom"]',
};

test("SwiftUI forwards the complete bundle and fixed phone profile only", async () => {
  const image = await requestNativePreview("swiftui", surface, signal, async (url, init) => {
    assert.ok(url.endsWith("/api/preview/swiftui/render"));
    assert.deepEqual(JSON.parse(init.body), { surface: artifact, device_profile: "iphone-17-pro" });
    assert.equal(init.signal, signal);
    return new Response("mock-png", { headers });
  });
  assert.deepEqual([image.width, image.height, image.density], [1206, 2622, 3]);
  assert.deepEqual(image.diagnostics, ["Catalyst iPad idiom"]);
});

test("Mac worker unavailable reports a recoverable error", async () => {
  await assert.rejects(requestNativePreview("swiftui", surface, signal, async () => new Response(
    JSON.stringify({ detail: "Start the Mac Catalyst preview worker on this Mac." }),
    { status: 503, headers: { "Content-Type": "application/json" } },
  )), /503.*Start the Mac Catalyst/);
});

test("SwiftUI capability requires an explicit true from the backend", async (t) => {
  for (const payload of [{ swiftui: true }, { swiftui: false }, { swiftui: "true" }, {}, null]) {
    t.mock.method(globalThis, "fetch", async () => new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } }));
    assert.equal(await swiftuiPreviewAvailable(signal), payload?.swiftui === true);
    t.mock.restoreAll();
  }
  t.mock.method(globalThis, "fetch", async () => new Response("disabled", { status: 404 }));
  assert.equal(await swiftuiPreviewAvailable(signal), false);
});

test("the SwiftUI tab shows the preview only where a Mac host exists", () => {
  assert.equal(swiftuiPreviewAccess(true), "preview");
  assert.equal(swiftuiPreviewAccess(false), "unavailableHere");
  // Nothing until it is known.
  assert.equal(swiftuiPreviewAccess(null), null);
});
