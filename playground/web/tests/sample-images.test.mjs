import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";
import { PLAYGROUND_SAMPLE_IMAGES, SAMPLE_IMAGE_PREFIX, withPlaygroundSampleImages } from "../src/playground/flow/widget/sampleImages.ts";

test("a sample photo address points at the Playground's own copy; nothing else changes", () => {
  const data = {
    rows: [
      { image: `${SAMPLE_IMAGE_PREFIX}hotel-1.webp`, name: "Cedar Lantern House" },
      { image: `${SAMPLE_IMAGE_PREFIX}../secret.txt` },
      { image: "https://example.test/hotel-1.webp" },
    ],
    count: 3,
  };
  assert.deepEqual(withPlaygroundSampleImages(data), {
    rows: [
      { image: `${PLAYGROUND_SAMPLE_IMAGES}hotel-1.webp`, name: "Cedar Lantern House" },
      { image: `${SAMPLE_IMAGE_PREFIX}../secret.txt` },
      { image: "https://example.test/hotel-1.webp" },
    ],
    count: 3,
  });
});

test("every photo a preset names is in the Playground's own folder", () => {
  const folder = new URL("../public/samples/images/", import.meta.url);
  const catalog = readFileSync(new URL("../public/presets/chat-widget/catalog.json", import.meta.url), "utf8");
  const named = new Set([...catalog.matchAll(/https:\/\/littlepress\.ai\/samples\/images\/([a-z0-9-]+\.webp)/g)].map((match) => match[1]));
  assert.ok(named.size > 0);
  for (const name of named) assert.ok(existsSync(new URL(name, folder)), name);
  // The copy is the website's files, byte for byte.
  const website = new URL("../../../website/public/samples/images/", import.meta.url);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".webp"))) {
    assert.deepEqual(readFileSync(new URL(name, folder)), readFileSync(new URL(name, website)), name);
  }
});
