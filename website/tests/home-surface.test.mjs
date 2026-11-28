// The home page's bookshop widget is a real A2UI surface drawn by the Atlas Web renderer (at build
// time, scripts/render-sdk-previews.mjs). This reads it the way the renderer does, in both
// languages, and expects no problems: a renderer or catalog change that the widget no longer fits
// fails here before it shows up as a broken home page.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readA2uiSurfaceState } from "@littlepress/renderer-web";
import { homeCopy } from "../components/home/copy.ts";
import { bookshopSurface } from "../components/home/surface.ts";

for (const lang of ["en", "zh-Hans"]) {
  test(`the bookshop widget reads without problems (${lang})`, () => {
    const { language, copy } = homeCopy(lang);
    const state = readA2uiSurfaceState(bookshopSurface(copy, language));
    assert.ok(state, "the renderer could not read the surface");
    assert.deepEqual(state.issues, []);
    assert.equal(state.rootComponentId, "root");
    for (const id of ["metrics", "chart", "note", "write"]) assert.ok(state.componentIds.includes(id), `missing ${id}`);
  });
}
