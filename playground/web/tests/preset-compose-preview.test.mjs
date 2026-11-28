import test from "node:test";
import assert from "node:assert/strict";
import { artifact } from "./native-preview-fixture.mjs";
import { nativePreviewProfiles } from "../src/playground/nativePreviewApi.ts";
import { NativePreviewCache } from "../src/playground/nativePreviewCache.ts";
import { readFile } from "node:fs/promises";
import { nativeSurfacePayload } from "../src/playground/nativePreviewApi.ts";
import { parseChatWidgetPresetCatalog } from "../src/playground/flow/widget/chatWidgetPresetCatalog.ts";
import { presetPreviewSurface, previewBytesHash, previewSurfaceHash, withPresetComposePreviews } from "../src/playground/presetComposePreview.ts";

const signal = () => new AbortController().signal;
async function fixture() {
  const profile = nativePreviewProfiles.compose[0];
  // Only the transport header is needed here; the image/container and browser checks decode
  // actual renderer PNGs. This unit test does not claim that these bytes draw a picture.
  const png = Buffer.alloc(24);
  Buffer.from([137,80,78,71,13,10,26,10]).copy(png);
  png.write("IHDR", 12); png.writeUInt32BE(profile.widthPx, 16); png.writeUInt32BE(profile.heightPx, 20);
  const hash = await previewBytesHash(png);
  const key = `${await previewSurfaceHash(artifact)}:${profile.id}`;
  const entry = { sha256: hash, width: profile.widthPx, height: profile.heightPx, density: profile.density, diagnostics: ["existing warning"] };
  return { png, hash, key, entry, manifest: { version: 1, images: { [key]: entry } } };
}

test("public artifact identity ignores key order and includes actual contents and IDs", async () => {
  const reordered = Object.fromEntries(Object.entries(artifact).reverse());
  assert.equal(await previewSurfaceHash(reordered), await previewSurfaceHash(artifact));
  assert.notEqual(await previewSurfaceHash({ ...artifact, artifact_id: "generated.other" }), await previewSurfaceHash(artifact));
  assert.notEqual(await previewSurfaceHash({ ...artifact, revision: artifact.revision + 1 }), await previewSurfaceHash(artifact));
});

test("exact preset uses its PNG and diagnostics, then shares the existing memory cache", async () => {
  const f = await fixture(); let live = 0; const requests = [];
  const fetcher = async (url) => {
    requests.push(url);
    return url.endsWith("manifest.json") ? Response.json(f.manifest) : new Response(f.png, { headers: { "content-type": "image/png" } });
  };
  const request = withPresetComposePreviews(async () => { live++; throw Error("unexpected live render"); });
  const cache = new NativePreviewCache((...args) => request(args[0],args[1],args[2],fetcher,args[4],args[5]));
  const first = await cache.load("compose", artifact, signal());
  assert.equal(await cache.load("compose", artifact, signal()), first);
  assert.deepEqual(first.diagnostics, ["existing warning"]);
  assert.equal(first.blob.size, f.png.length);
  assert.equal(live, 0);
  assert.deepEqual(requests, ["/presets/compose/manifest.json", `/presets/compose/${f.hash}.png`]);
});

test("new results and unmatched profiles stay live; Report and SwiftUI skip preset lookup", async () => {
  const f=await fixture(); const calls=[]; let lookups=0;
  const request=withPresetComposePreviews(async (...args) => { calls.push(args); return { live:true }; });
  const fetcher=async () => { lookups++; return Response.json(f.manifest); };
  await request("compose",{...artifact,artifact_id:"new.private.result"},signal(),fetcher);
  await request("compose",artifact,signal(),fetcher,"device","pixel-11-pro-fold-unfolded");
  assert.equal(lookups,1);
  await request("compose",artifact,signal(),fetcher,"page");
  await request("swiftui",artifact,signal(),fetcher);
  assert.equal(lookups,1); assert.equal(calls.length,4);
  assert.equal(calls[0][1].artifact_id,"new.private.result");
  assert.equal(calls[2][4],"page");
});

test("missing, incompatible or corrupted build assets fall back to the live worker", async () => {
  for(const failure of ["missing","html","dimensions","density","path","diagnostics","hash","header"]){
    const f=await fixture(); let live=0;
    if(failure==="dimensions")f.entry.width++;
    if(failure==="density")f.entry.density=2;
    if(failure==="path")f.entry.sha256="../private";
    if(failure==="diagnostics")f.entry.diagnostics=[false];
    if(failure==="hash")f.png[23]^=1;
    if(failure==="header"){f.png[0]=0;f.entry.sha256=await previewBytesHash(f.png);}
    const request=withPresetComposePreviews(async()=>{live++;return{live:true};});
    const fetcher=async(url)=>{
      if(failure==="missing")return new Response("missing",{status:404});
      if(failure==="html")return new Response("<html>");
      return url.endsWith("manifest.json")?Response.json(f.manifest):new Response(f.png,{headers:{"content-type":"image/png"}});
    };
    assert.deepEqual(await request("compose",artifact,signal(),fetcher),{live:true},failure);
    assert.equal(live,1,failure);
  }
});

test("cancelling a preset lookup never starts a replacement live render", async () => {
  const f=await fixture();const controller=new AbortController();let live=0;
  const request=withPresetComposePreviews(async()=>{live++;throw Error("unexpected");});
  const fetcher=async()=>{controller.abort();return Response.json(f.manifest);};
  await assert.rejects(request("compose",artifact,controller.signal,fetcher),{name:"AbortError"});
  assert.equal(live,0);
});

test("the build keys every preset image by the surface the page asks for, photo presets included", async () => {
  const raw = JSON.parse(await readFile(new URL("../public/presets/chat-widget/catalog.json", import.meta.url), "utf8"));
  const page = parseChatWidgetPresetCatalog(raw);
  const photoPresets = [];
  for (const [index, entry] of raw.entries.entries()) {
    const shown = page.entries[index];
    const pageKey = await previewSurfaceHash(nativeSurfacePayload(shown.artifact ?? shown.result));
    assert.equal(await previewSurfaceHash(presetPreviewSurface(entry)), pageKey, entry.scenarioId);
    // Keyed on the published photo addresses (what the build did before), these never matched.
    const published = await previewSurfaceHash(nativeSurfacePayload(entry.artifact ?? entry.result));
    if (published !== pageKey) photoPresets.push(entry.scenarioId);
  }
  assert.deepEqual(photoPresets.sort(), ["headphones-with-photos", "hotels-with-photos", "restaurant-with-photos"]);
});

