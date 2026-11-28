import test from "node:test";
import assert from "node:assert/strict";

import { deletePointer, joinPointer, parsePointer, readPointer, writePointer } from "../src/core/pointer.ts";

test("parsePointer follows RFC 6901 escaping rules", () => {
  assert.deepEqual(parsePointer(""), []);
  assert.deepEqual(parsePointer("/data/episode/title"), ["data", "episode", "title"]);
  assert.deepEqual(parsePointer("/a~1b/c~0d"), ["a/b", "c~d"]);
  assert.equal(parsePointer("data/episode"), null, "a pointer must start with /");
});

test("readPointer walks objects and arrays", () => {
  const root = { data: { chapters: [{ title: "one" }, { title: "two" }] } };

  assert.equal(readPointer(root, "/data/chapters/1/title"), "two");
  assert.deepEqual(readPointer(root, "/data/chapters/0"), { title: "one" });
  assert.equal(readPointer(root, "/data/chapters/9/title"), undefined);
  assert.equal(readPointer(root, "/missing/deep"), undefined);
  assert.equal(readPointer(root, "not-a-pointer"), undefined);
});

test("writePointer clones only the touched path", () => {
  const root = {
    data: { chapters: [{ title: "one" }, { title: "two" }], keep: { untouched: true } },
    runtimeState: { positionMs: 0 },
  };

  const next = writePointer(root, "/data/chapters/1/title", "two, revisited");

  assert.equal(readPointer(next, "/data/chapters/1/title"), "two, revisited");
  assert.equal(readPointer(root, "/data/chapters/1/title"), "two", "the input is never mutated");
  assert.notEqual(next, root);
  assert.notEqual(next.data.chapters, root.data.chapters);
  assert.equal(next.data.keep, root.data.keep, "untouched branches keep their identity");
  assert.equal(next.runtimeState, root.runtimeState);
});

test("writePointer creates missing containers, choosing arrays for numeric segments", () => {
  const withObject = writePointer({}, "/data/episode/title", "New");
  assert.deepEqual(withObject, { data: { episode: { title: "New" } } });

  const withArray = writePointer({}, "/data/items/0", "first");
  assert.ok(Array.isArray(readPointer(withArray, "/data/items")));
  assert.equal(readPointer(withArray, "/data/items/0"), "first");
});

test("writePointer with an empty pointer replaces the whole document", () => {
  assert.deepEqual(writePointer({ a: 1 }, "", { b: 2 }), { b: 2 });
});

test("deletePointer removes keys and splices arrays", () => {
  const root = { data: { ads: { slot: { id: "a" } }, items: ["x", "y", "z"] } };

  const withoutSlot = deletePointer(root, "/data/ads/slot");
  assert.equal(readPointer(withoutSlot, "/data/ads/slot"), undefined);
  assert.deepEqual(readPointer(root, "/data/ads/slot"), { id: "a" });

  const withoutItem = deletePointer(root, "/data/items/1");
  assert.deepEqual(readPointer(withoutItem, "/data/items"), ["x", "z"]);
});

test("joinPointer escapes appended segments", () => {
  assert.equal(joinPointer("/data/related", 2), "/data/related/2");
  assert.equal(joinPointer("/data", "a/b"), "/data/a~1b");
});
