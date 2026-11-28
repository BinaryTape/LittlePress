import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";
import { normalizeMapPlaces, groupMapPlaces, isSafeMapUrl } from "../dist/answer/mapComponent.js";
import { createActionSession } from "../dist/controls/actionDispatch.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fixturePath = path.resolve(__dirname, "../../../../contracts/fixtures/renderer/map-widget.json");
const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));

function surfaceWithPlaces(places, { answerState = "done", connectRoute = true, streaming } = {}) {
  return applyMessages(createEmptyA2uiState(), [
    { version: "v1.0", createSurface: { surfaceId: "map_test", catalogId: "https://littlepress.dev/catalogs/base/v1" } },
    { version: "v1.0", updateDataModel: { surfaceId: "map_test", path: "/runtimeState/answerState", value: answerState } },
    { version: "v1.0", updateDataModel: { surfaceId: "map_test", path: "/data/places", value: places } },
    {
      version: "v1.0",
      updateComponents: {
        surfaceId: "map_test",
        components: [
          { id: "root", component: "LPStack_Default", axis: "vertical", gap: "md", children: ["map-1"] },
          {
            id: "map-1",
            component: "LPMap_Default",
            title: "Planned stops",
            caption: "Host places",
            connectRoute,
            ...(streaming === undefined ? {} : { streaming }),
            places: { path: "/data/places" },
          },
        ],
      },
    },
  ]);
}

test("normalizeMapPlaces enforces bounds, unique id, max 50, and strict https url", () => {
  const valid = normalizeMapPlaces(fixture.places);
  assert.equal(valid.length, 5);
  assert.equal(valid.filter((p) => p.url).length, 3);
  assert.equal(valid[2].url, undefined);

  assert.deepEqual(normalizeMapPlaces([]), []);
  assert.deepEqual(
    normalizeMapPlaces([
      { id: "dup", name: "A", lat: 35.0, lng: 135.0 },
      { id: "dup", name: "B", lat: 35.1, lng: 135.1 },
    ]),
    [],
  );
  assert.deepEqual(normalizeMapPlaces([{ id: "bad-lat", name: "North", lat: 95, lng: 135 }]), []);
  assert.deepEqual(normalizeMapPlaces([{ id: "bad-lng", name: "East", lat: 35, lng: -185 }]), []);
  assert.deepEqual(
    normalizeMapPlaces(Array.from({ length: 51 }, (_, i) => ({ id: `p${i}`, name: `Stop ${i}`, lat: 35, lng: 135 }))),
    [],
  );

  // HTTP and custom non-executable schemes are kept; userinfo and executable URLs are stripped.
  const stripped = normalizeMapPlaces([
    { id: "p1", name: "Spot", lat: 35, lng: 135, url: "http://example.com/spot" },
    { id: "p2", name: "Spot 2", lat: 35, lng: 135, url: "https://@example.com/spot" },
    { id: "p3", name: "Spot 3", lat: 35, lng: 135, url: "javascript:alert(1)" },
  ]);
  assert.equal(stripped.length, 3);
  assert.equal(stripped[0].url, "http://example.com/spot");
  assert.equal(stripped[1].url, undefined);
  assert.equal(stripped[2].url, undefined);
  assert.equal(isSafeMapUrl("https://example.com/place"), true);
  assert.equal(isSafeMapUrl("http://127.0.0.1:8080/place"), true);
  assert.equal(isSafeMapUrl("tel:+12025550123"), true);
  assert.equal(isSafeMapUrl("https://@example.com/place"), false);
  assert.equal(isSafeMapUrl("javascript:alert(1)"), false);
  assert.equal(isSafeMapUrl("data:text/html,<script>1</script>"), false);
});

test("groupMapPlaces groups by day and sorts by order while preserving tie order", () => {
  const groups = groupMapPlaces(fixture.places, false);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].label, "Day 1");
  assert.deepEqual(groups[0].places.map((p) => p.id), ["kyoto-station", "fushimi-inari", "kiyomizu-dera"]);
  assert.equal(groups[1].label, "Day 2");
  assert.deepEqual(groups[1].places.map((p) => p.id), ["arashiyama-grove", "kinkaku-ji"]);

  const zhGroups = groupMapPlaces(fixture.places, true);
  assert.equal(zhGroups[0].label, "第 1 天");
  assert.equal(zhGroups[1].label, "第 2 天");
});

test("LPMap_Default is registered in rendererRegistry and degrades cleanly on empty/invalid places", () => {
  assert.equal(typeof rendererRegistry["lp.map"], "function");
  assert.equal(typeof rendererRegistry["LPMap_Default"], "function");

  const validState = applyMessages(createEmptyA2uiState(), fixture.messages);
  const validComp = validState.components["trip-map"];
  const context = {
    state: validState,
    registry: rendererRegistry,
    binding: { dataModel: validState.dataModel, itemPointer: null },
    onAction: () => {},
    actionSession: createActionSession(() => undefined, () => {}, "rev1"),
    layout: "flow",
    depth: 0,
    ancestors: [],
  };
  const rendered = rendererRegistry["LPMap_Default"](validComp, context);
  assert.ok(rendered !== null);

  const emptyState = surfaceWithPlaces([]);
  const emptyRendered = rendererRegistry["LPMap_Default"](emptyState.components["map-1"], {
    ...context,
    state: emptyState,
    binding: { dataModel: emptyState.dataModel, itemPointer: null },
  });
  assert.equal(emptyRendered?.type?.name, "EmptyComponent");
});

test("shared map-widget validationCases enforce Unicode code-point limits and NFC ID rules", () => {
  assert.ok(Array.isArray(fixture.validationCases) && fixture.validationCases.length > 0);
  for (const entry of fixture.validationCases) {
    const parsed = normalizeMapPlaces(entry.places);
    assert.equal(parsed.length, entry.rendererCount, entry.name);
    if (Object.hasOwn(entry, "expectedUrl")) {
      assert.equal(parsed[0]?.url ?? null, entry.expectedUrl, entry.name);
    }
    if (Object.hasOwn(entry, "expectedOrder")) {
      assert.equal(parsed[0]?.order ?? null, entry.expectedOrder, entry.name);
    }
  }
});
