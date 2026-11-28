import test from "node:test";
import assert from "node:assert/strict";
import { NativePreviewCache } from "../src/playground/nativePreviewCache.ts";

const surface = (id) => ({ a2ui: { messages: [id] } });
const image = (id) => ({ blob: new Blob([id]), width: 402, height: 874, density: 1, diagnostics: [] });
const tick = () => new Promise((resolve) => setImmediate(resolve));

function harness() {
  const calls = [];
  const cache = new NativePreviewCache((renderer, input, _signal, _fetcher, layout, profileId) => new Promise((resolve, reject) => {
    calls.push({ renderer, input, layout, profileId, resolve, reject });
  }));
  return { cache, calls };
}

test("prefetch and foreground share a request; cancelling one subscriber keeps the other", async () => {
  const {cache, calls} = harness();
  const background = new AbortController(), foreground = new AbortController();
  const prefetched = cache.load("compose", surface("A"), background.signal);
  const opened = cache.load("compose", surface("A"), foreground.signal);
  const cancelled = assert.rejects(prefetched, {name: "AbortError"});
  background.abort();
  calls[0].resolve(image("A"));
  await cancelled;
  assert.equal((await opened).blob.size, 1);
  assert.equal(calls.length, 1);
});

test("rapid navigation drops obsolete queued work and serializes active renders", async () => {
  const {cache, calls} = harness();
  const a=new AbortController(), b=new AbortController(), c=new AbortController();
  const pa=cache.load("compose", surface("A"), a.signal);
  const pb=cache.load("compose", surface("B"), b.signal);
  const pc=cache.load("compose", surface("C"), c.signal);
  const cancelled=Promise.all([assert.rejects(pa,{name:"AbortError"}),assert.rejects(pb,{name:"AbortError"})]);
  a.abort(); b.abort();
  assert.equal(calls.length,1);
  calls[0].resolve(image("A"));
  await tick();
  assert.equal(calls.length,2);
  assert.deepEqual(calls[1].input,surface("C"));
  calls[1].resolve(image("C"));
  assert.equal(await (await pc).blob.text(),"C");
  await cancelled;
  assert.equal(await (await cache.load("compose",surface("A"),new AbortController().signal)).blob.text(),"A");
  assert.equal(calls.length,2);
});

test("failed speculative renders are not cached; opening retries", async () => {
  const {cache,calls}=harness();
  const first=cache.load("compose",surface("A"),new AbortController().signal);
  calls[0].reject(new Error("Worker offline"));
  await assert.rejects(first,/Worker offline/);
  await tick();
  const retry=cache.load("compose",surface("A"),new AbortController().signal);
  calls[1].resolve(image("recovered"));
  assert.equal(await (await retry).blob.text(),"recovered");
});

test("renderer and full surface identity isolate images; refresh invalidates the cached payload", async () => {
  const {cache,calls}=harness();
  const signal=new AbortController().signal;
  const compose=cache.load("compose",surface("A"),signal);
  const swift=cache.load("swiftui",surface("A"),signal);
  calls[0].resolve(image("compose")); calls[1].resolve(image("swift"));
  await Promise.all([compose,swift]); await tick();
  cache.invalidate("compose",surface("A"));
  const refresh=cache.load("compose",surface("A"),signal);
  calls[2].resolve(image("fresh"));
  assert.equal(await (await refresh).blob.text(),"fresh");
  assert.equal(await (await cache.load("swiftui",surface("A"),signal)).blob.text(),"swift");
});

test("a full page and a phone screen of the same surface are separate images", async () => {
  const calls = [];
  const cache = new NativePreviewCache((renderer, input, _signal, _fetcher, layout) => new Promise((resolve) => {
    calls.push({ renderer, input, layout, resolve });
  }));
  const signal = new AbortController().signal;
  const device = cache.load("compose", surface("A"), signal);
  const page = cache.load("compose", surface("A"), signal, "page");
  assert.deepEqual(calls.map((call) => call.layout), ["device"]);
  calls[0].resolve(image("device"));
  await device; await tick();
  assert.deepEqual(calls.map((call) => call.layout), ["device", "page"]);
  calls[1].resolve(image("page"));
  assert.equal(await (await page).blob.text(), "page");
  cache.invalidate("compose", surface("A"), "page");
  assert.equal(await (await cache.load("compose", surface("A"), signal)).blob.text(), "device");
  assert.equal(calls.length, 2);
});

test("three device profiles are isolated, serialized, and one failed profile retries alone", async () => {
  const {cache, calls} = harness();
  const signal = new AbortController().signal;
  const phone = cache.load("compose", surface("A"), signal, "device", "pixel-10-pro");
  const folded = cache.load("compose", surface("A"), signal, "device", "pixel-11-pro-fold-folded");
  const unfolded = cache.load("compose", surface("A"), signal, "device", "pixel-11-pro-fold-unfolded");
  assert.deepEqual(calls.map((call) => call.profileId), ["pixel-10-pro"]);
  calls[0].resolve(image("phone")); await phone; await tick();
  assert.deepEqual(calls.map((call) => call.profileId), ["pixel-10-pro", "pixel-11-pro-fold-folded"]);
  calls[1].reject(new Error("folded failed")); await assert.rejects(folded, /folded failed/); await tick();
  assert.equal(calls[2].profileId, "pixel-11-pro-fold-unfolded");
  calls[2].resolve(image("unfolded")); await unfolded; await tick();

  const cachedPhone = await cache.load("compose", surface("A"), signal, "device", "pixel-10-pro");
  const cachedUnfolded = await cache.load("compose", surface("A"), signal, "device", "pixel-11-pro-fold-unfolded");
  assert.equal(await cachedPhone.blob.text(), "phone");
  assert.equal(await cachedUnfolded.blob.text(), "unfolded");
  const retry = cache.load("compose", surface("A"), signal, "device", "pixel-11-pro-fold-folded");
  assert.equal(calls.length, 4);
  calls[3].resolve(image("folded recovered"));
  assert.equal(await (await retry).blob.text(), "folded recovered");
});

test("the cache keeps far more than one visit's worth of report pages", async () => {
  const {cache, calls} = harness();
  const signal = new AbortController().signal;
  for (let index = 0; index < 120; index += 1) {
    const loaded = cache.load("compose", surface(`R${index}`), signal, "page");
    calls[index].resolve(image(`R${index}`));
    await loaded; await tick();
  }
  // The first of 120 pages is still cached: the old limit of 96 would have dropped it.
  assert.equal(await (await cache.load("compose", surface("R0"), signal, "page")).blob.text(), "R0");
  assert.equal(calls.length, 120);
});
