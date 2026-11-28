import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { tapEveryAction as clickRendererActions } from "./m3-renderer-browser.mjs";

import {
  CloudGenerator,
  createDshGenerateRequest,
  DshAdapter,
  HostBridge,
} from "../dist/index.js";

const baseUrl = process.argv[2];
assert.match(baseUrl ?? "", /^http:\/\/127\.0\.0\.1:\d+$/u);
// After the TypeScript HostBridge, the Python one replays the same taps from this file.
const handoffDir = mkdtempSync(join(tmpdir(), "littlepress-m3-host-"));
process.on("exit", () => rmSync(handoffDir, { recursive: true, force: true }));
const pythonHandoff = join(handoffDir, "handoff.json");

// Each action's payload schema is closed and lists only the partner's own fields, as the
// public contract requires. A field LittlePress added to the event context would make the
// HostBridge refuse the tap before the handler runs.
const allowedActions = [
  {
    name: "reservation.slot.select",
    label: "Choose time",
    risk: "low",
    loading_behavior: "component",
    invokes_model: false,
    payload_schema: {
      type: "object",
      properties: { item_id: { type: "string" } },
      required: ["item_id"],
      additionalProperties: false,
    },
    payload_bindings: { item_id: { source: "item", path: "/id" } },
  },
  {
    name: "restaurant.save",
    label: "Save restaurant",
    risk: "low",
    loading_behavior: "component",
    invokes_model: false,
    payload_schema: {
      type: "object",
      properties: { restaurant_id: { type: "string" } },
      required: ["restaurant_id"],
      additionalProperties: false,
    },
    payload_bindings: { restaurant_id: { source: "data", path: "/restaurant_id" } },
  },
];

/** Adapt only the existing renderer/SDK field names; payload and row identity are unchanged. */
async function tapEveryAction(artifact) {
  const actions = await clickRendererActions(artifact);
  return actions.map((action) => ({
    actionName: action.name,
    payload: action.payload,
    ...(action.itemId === undefined ? {} : { itemId: action.itemId }),
  })).sort((left, right) => left.actionName.localeCompare(right.actionName));
}

const handled = [];
const rendered = [];
const receipts = [];
let tapped = [];
let invocation = 0;
const host = new HostBridge({ createInvocationId: () => `invoke_m3_00${++invocation}` });
host.register("reservation.slot.select", (event) => {
  handled.push(event);
  return { accepted: true, itemId: event.payload.item_id };
});
host.register("restaurant.save", (event) => {
  handled.push(event);
  return { saved: event.payload.restaurant_id };
});

const generator = new CloudGenerator({
  baseUrl,
  apiToken: "m3-integration-token-0001",
  // No model is configured for this check, and it spends nothing.
  engine: "offline",
});
const presentation = {
  requestId: "req_m3_integration_001",
  question: "Book a quiet table for two at 19:45.",
  instructions: "Show the available dinner time and let the user select it.",
  answer: "The restaurant has an available dinner slot.",
  data: {
    title: "Ember 27", restaurant_id: "rest_ember_27",
    items: [{ id: "slot_1945", title: "19:45", available: true, secret: { token: "UNUSED-PRIVATE-TOKEN" } }],
  },
  actions: {
    allowed: allowedActions,
    required: allowedActions.map((action) => action.name),
  },
  locale: "en-SG",
  footprint: "medium",
  state: "success",
  chrome: { frame: "card", section_dividers: "subtle", item_dividers: "inset" },
  renderTarget: {
    protocol: "a2ui",
    protocol_version: "1.0",
    catalog: {
      id: "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
      version: "1.0.0",
    },
    capabilities: [],
  },
};
const adapter = new DshAdapter({
  generator,
  host,
  renderer: {
    async render(artifact, wiring) {
      rendered.push(artifact);
      tapped = await tapEveryAction(artifact);
      writeFileSync(
        pythonHandoff,
        JSON.stringify({ request: createDshGenerateRequest(presentation), artifact, taps: tapped }),
      );
      for (const tap of tapped) receipts.push(await wiring.onAction(tap));
    },
  },
});

const events = [];
let typescriptRefusal;
try {
  for await (const event of adapter.present(presentation)) {
    events.push(event);
  }
} catch (error) {
  typescriptRefusal = error;
}

// The Python HostBridge replays the same taps whatever the TypeScript one decided, so a
// payload either of them refuses is reported by both before this script fails.
const python = existsSync(pythonHandoff)
  ? spawnSync(
    "uv",
    [
      "run",
      "--directory",
      join(dirname(fileURLToPath(import.meta.url)), "../../python"),
      "python",
      "tests/m3_host_integration.py",
      pythonHandoff,
    ],
    { stdio: "inherit" },
  )
  : null;

assert.equal(typescriptRefusal, undefined, `the TypeScript half failed: ${typescriptRefusal?.stack}`);
const failed = events.find((event) => event.event === "failed");
assert.equal(
  failed,
  undefined,
  `generation failed: ${failed?.error?.code ?? "unknown"}: ${failed?.error?.message ?? "no message"}`,
);
assert.deepEqual(events.map((event) => event.event), [
  "started",
  "progress",
  "surface",
  "completed",
]);
assert.deepEqual(events.map((event) => event.sequence), [0, 1, 2, 3]);
assert.equal(rendered.length, 1, "the same artifact revision must render once");
assert.equal(rendered[0].request_id, "req_m3_integration_001");
assert.ok(rendered[0].messages.length > 0);
assert.deepEqual(
  tapped.map((tap) => tap.actionName),
  ["reservation.slot.select", "restaurant.save"],
  "the offline engine must place both required actions",
);
assert.deepEqual(receipts, [{ accepted: true, itemId: "slot_1945" }, { saved: "rest_ember_27" }]);
assert.equal(handled.length, 2);
assert.equal(handled[0].item_id, "slot_1945");
assert.deepEqual(handled[0].payload, { item_id: "slot_1945" });
assert.deepEqual(handled[1].payload, { restaurant_id: "rest_ember_27" });
for (const event of handled) {
  assert.equal(event.request_id, "req_m3_integration_001");
  assert.equal(event.surface_id, rendered[0].surface_id);
}

assert.ok(!JSON.stringify(events).includes("UNUSED-PRIVATE-TOKEN"), "unused raw leaves must not reach any event");
const originalRequest = createDshGenerateRequest(presentation);
const freshData = structuredClone(presentation.data);
freshData.restaurant_id = "rest_ember_28";
freshData.items = [
  { id: "slot_2015", title: "20:15", available: true, secret: { token: "UNUSED-PRIVATE-TOKEN" } },
  ...freshData.items,
];
const recovered = await generator.updateData(originalRequest, rendered[0].run_id, freshData);
assert.equal(recovered.revision, rendered[0].revision + 1);
assert.ok(!JSON.stringify(recovered).includes("UNUSED-PRIVATE-TOKEN"));
const refreshedTaps = await tapEveryAction(recovered);
const refreshedSurface = host.attach(originalRequest, recovered);
for (const tap of refreshedTaps) await refreshedSurface.dispatch(tap);
assert.ok(handled.some((event) => event.revision === recovered.revision && event.item_id === "slot_2015"));
assert.ok(handled.some((event) => event.revision === recovered.revision && event.payload.restaurant_id === "rest_ember_28"));
writeFileSync(pythonHandoff, JSON.stringify({ request: originalRequest, artifact: recovered, taps: refreshedTaps, refresh_data: freshData }));
const refreshedPython = spawnSync("uv", [
  "run", "--directory", join(dirname(fileURLToPath(import.meta.url)), "../../python"),
  "python", "tests/m3_host_integration.py", pythonHandoff, baseUrl,
], { stdio: "inherit" });
assert.equal(refreshedPython.status, 0, "Python refresh/get/reattach must accept actual renderer taps");

console.log("[check-m3-integration] Cloud -> DSH -> Web renderer -> TypeScript Host Action passed.");

assert.ok(python, "the renderer resolved no taps for the Python HostBridge");
assert.equal(python.error, undefined, `could not start the Python HostBridge check: ${python.error}`);
assert.equal(python.status, 0, "the Python HostBridge refused the taps the Web renderer resolved");
