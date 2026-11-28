import test from "node:test";
import assert from "node:assert/strict";

import {
  defaultValueFunctions,
  readBindingPointer,
  resolveBoolean,
  resolveNumber,
  resolveRecordList,
  resolveString,
  resolveStringList,
  resolveValue,
} from "../src/core/binding.ts";
const dataModel = {
  data: {
    episode: { title: "How AI changes editorial workflows", durationMs: 2040000 },
    takeaways: ["one", "two", "three"],
    chapters: [{ title: "First" }, { title: "Second" }, { title: "Third" }],
    related: [{ title: "Native dynamic surfaces without WebView", url: "https://example.com/native-dynamic-surfaces" }],
  },
  runtimeState: { summaryExpanded: true },
};

test("absolute path bindings resolve against the data model root", () => {
  const context = { dataModel, itemPointer: null };

  assert.equal(
    resolveString({ path: "/data/episode/title" }, context),
    "How AI changes editorial workflows",
  );
  assert.equal(resolveNumber({ path: "/data/episode/durationMs" }, context), 2040000);
  assert.equal(resolveBoolean({ path: "/runtimeState/summaryExpanded" }, context), true);
  assert.equal(resolveStringList({ path: "/data/takeaways" }, context).length, 3);
  assert.equal(resolveRecordList({ path: "/data/chapters" }, context).length, 3);
});

test("relative bindings resolve against the current template row", () => {
  const rowContext = { dataModel, itemPointer: "/data/related/0" };

  assert.equal(resolveString({ path: "title" }, rowContext), "Native dynamic surfaces without WebView");
  assert.equal(resolveString({ path: "url" }, rowContext), "https://example.com/native-dynamic-surfaces");

  const rootContext = { dataModel, itemPointer: null };
  assert.equal(resolveString({ path: "title" }, rootContext), null, "relative pointers need a row context");
});

test("FunctionCall values run the catalog's client functions", () => {
  const context = { dataModel, itemPointer: null };

  assert.equal(
    resolveString({ call: "formatDuration", args: { ms: { path: "/data/episode/durationMs" } } }, context),
    "34 min",
  );
  assert.equal(defaultValueFunctions.formatDuration({ ms: 3900000 }, context), "1h 5m");
  assert.equal(defaultValueFunctions.formatDuration({ ms: 0 }, context), null);
  assert.equal(resolveValue({ call: "notInCatalog", args: {} }, context), null, "unknown functions resolve to null");
});

test("literals pass through and missing values coerce to null", () => {
  const context = { dataModel: { data: {} }, itemPointer: null };

  assert.equal(resolveString("Takeaways", context), "Takeaways");
  assert.equal(resolveBoolean(true, context), true);
  assert.equal(resolveString({ path: "/data/nope" }, context), null);
  assert.equal(resolveNumber({ path: "/data/nope" }, context), null);
  assert.deepEqual(resolveStringList({ path: "/data/nope" }, context), []);
});

test("readBindingPointer reports the absolute pointer an array binding addresses", () => {
  const context = { dataModel: {}, itemPointer: "/data/related/1" };

  assert.equal(readBindingPointer({ path: "/data/chapters" }, context), "/data/chapters");
  assert.equal(readBindingPointer({ path: "items" }, context), "/data/related/1/items");
  assert.equal(readBindingPointer("literal", context), null);
});


test("bound scalar text preserves false, true and zero without serializing objects", () => {
  const context = { dataModel: {data:{no:false,yes:true,zero:0,object:{secret:"PRIVATE"},list:[false],empty:null}}, itemPointer:null };
  for (const [field,expected] of [["no","false"],["yes","true"],["zero","0"]]) {
    assert.equal(resolveString({path:"/data/"+field},context),expected);
  }
  for (const field of ["object","list","empty","missing"]) {
    assert.equal(resolveString({path:"/data/"+field},context),null);
  }
});
