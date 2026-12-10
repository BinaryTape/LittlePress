import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseAegisRuntimeManifest } from "../dist/aegis-runtime/index.js";
import {
  AEGIS_UI_HOST_LIMITS, AEGIS_UI_RUNTIME, AEGIS_UI_CINEMATIC_RUNTIME, AEGIS_UI_SCENE_RUNTIME, AegisRuntimeError, parseAegisUiEnvelope, parseAegisUiEnvironment, parseAegisUiRuntimeManifest,
} from "../dist/aegis-ui-runtime/index.js";

const registered = name => JSON.parse(readFileSync(new URL(`../../../../../aegis/spec/runtime/${name}/manifest.json`, import.meta.url), "utf8"));
const identity = { bridge_version: 1, instance_id: "instance-1", session_id: "session-1", execution_epoch: 1, request_id: "request-1" };
const envelope = (kind, payload) => ({ ...identity, kind, payload });
const rejects = (run, rule) => assert.throws(run, error => error instanceof AegisRuntimeError && (rule === undefined || error.rule === rule));

test("the registered manifest of the second runtime is accepted, and only by its own parser", () => {
  const manifest = parseAegisUiRuntimeManifest(registered("aegis-quickjs-ui/2.0.0"));
  assert.deepEqual({ id: manifest.runtime_id, version: manifest.runtime_version }, AEGIS_UI_RUNTIME);
  assert.equal(manifest.image_limits, undefined);
  const manifest210 = parseAegisUiRuntimeManifest(registered("aegis-quickjs-ui/2.1.0"));
  assert.equal(manifest210.runtime_version, "2.1.0");
  assert.ok(manifest210.image_limits && !manifest210.image_limits.media_types.includes("image/svg+xml"));
  rejects(() => parseAegisRuntimeManifest(registered("aegis-quickjs-ui/2.0.0")));
  rejects(() => parseAegisUiRuntimeManifest(registered("aegis-quickjs-2d/1.0.0")));
  rejects(() => parseAegisUiRuntimeManifest({ ...registered("aegis-quickjs-ui/2.0.0"), image_limits: manifest210.image_limits }), "image_limits");
  const missing210 = structuredClone(registered("aegis-quickjs-ui/2.1.0"));
  delete missing210.image_limits;
  rejects(() => parseAegisUiRuntimeManifest(missing210), "image_limits");
  const svg210 = structuredClone(registered("aegis-quickjs-ui/2.1.0"));
  svg210.image_limits.media_types = ["image/png", "image/svg+xml"];
  rejects(() => parseAegisUiRuntimeManifest(svg210));
  // 2.2.0 and 2.3.0 keep the 2.1.0 image contract.
  for (const [version, runtime] of [["2.2.0", AEGIS_UI_CINEMATIC_RUNTIME], ["2.3.0", AEGIS_UI_SCENE_RUNTIME]]) {
    const manifest = parseAegisUiRuntimeManifest(registered(`aegis-quickjs-ui/${version}`));
    assert.deepEqual({ id: manifest.runtime_id, version: manifest.runtime_version }, runtime);
    assert.deepEqual(manifest.image_limits, manifest210.image_limits);
    const missing = structuredClone(registered(`aegis-quickjs-ui/${version}`));
    delete missing.image_limits;
    rejects(() => parseAegisUiRuntimeManifest(missing), "image_limits");
  }
});

test("an on-demand module needs its own script name and counts toward the runtime size", () => {
  const module = { asset_key: "scene3d.js", media_type: "text/javascript", size_bytes: 10, sha256: "a".repeat(64) };
  const withModules = modules => ({ ...registered("aegis-quickjs-ui/2.0.0"), modules });
  assert.equal(parseAegisUiRuntimeManifest(withModules([module])).modules.length, 1);
  rejects(() => parseAegisUiRuntimeManifest(withModules([module, module])), "module_key");
  rejects(() => parseAegisUiRuntimeManifest(withModules([{ ...module, asset_key: "worker.js" }])), "module_key");
  rejects(() => parseAegisUiRuntimeManifest(withModules([{ ...module, asset_key: "manifest.json" }])), "module_key");
  rejects(() => parseAegisUiRuntimeManifest(withModules([{ ...module, asset_key: "scene3d.wasm" }])), "module_key");
  rejects(() => parseAegisUiRuntimeManifest(withModules([{ ...module, size_bytes: AEGIS_UI_HOST_LIMITS.runtime_bytes }])));
});

test("report and content_size are bounded; kinds of the first runtime still parse", () => {
  assert.equal(parseAegisUiEnvelope(envelope("report", { name: "won", data: { score: 3 } })).kind, "report");
  assert.equal(parseAegisUiEnvelope(envelope("content_size", { width: 390, height: 640 })).kind, "content_size");
  assert.equal(parseAegisUiEnvelope(envelope("first_frame", { state_revision: 0 })).kind, "first_frame");
  rejects(() => parseAegisUiEnvelope(envelope("report", { name: "has space", data: 1 })));
  rejects(() => parseAegisUiEnvelope(envelope("report", { name: "won" })));
  rejects(() => parseAegisUiEnvelope(envelope("report", { name: "big", data: "x".repeat(AEGIS_UI_HOST_LIMITS.report_bytes) })), "report_bytes");
  rejects(() => parseAegisUiEnvelope(envelope("content_size", { width: 1, height: AEGIS_UI_HOST_LIMITS.content_extent + 1 })));
  rejects(() => parseAegisUiEnvelope(envelope("frame", {})));
});

const appearance = {
  color: { bg: "#111821", surface: "#1b2430", border: "#334052", text: "#f2f6fa", muted: "#a0b1c5", accent: "#78baff", accentText: "#0b1622", positive: "#7bdca4", danger: "#ffaaa5", warning: "#ffcf7a", track: "#2a354680" },
  text: { body: 30, title: 37.5, heading: 31.5, caption: 25.5 },
  boldText: true, minTouchTarget: 48, controlHeight: 40,
  radius: { control: 4, card: 16, pill: 999 },
  space: { gap: 16, cardPadding: 16, cardGap: 8 },
};
const environment = { theme: "dark", locale: "en", reducedMotion: true };
const changed = (path, value) => {
  const copy = structuredClone({ ...environment, appearance });
  const parts = path.split("."), last = parts.pop();
  const target = parts.reduce((node, part) => node[part], copy);
  if (value === undefined) delete target[last]; else target[last] = value;
  return copy;
};

test("an environment may carry an appearance; the environment message has the same checks", () => {
  for (const accepted of [environment, { ...environment, appearance }]) {
    // Parsed values are plain JSON snapshots, compared by content.
    assert.equal(JSON.stringify(parseAegisUiEnvironment(accepted)), JSON.stringify(accepted));
    assert.equal(JSON.stringify(parseAegisUiEnvelope(envelope("environment", accepted)).payload), JSON.stringify(accepted));
  }
  for (const rejected of [
    { ...environment, appearance: null }, { ...environment, theme: "sepia" }, { ...environment, extra: 1 },
    changed("appearance.color.bg", "white"), changed("appearance.color.bg", "#fff"), changed("appearance.color.track", undefined),
    changed("appearance.text.body", 4), changed("appearance.text.body", "17px"), changed("appearance.text.caption", undefined),
    changed("appearance.boldText", 1), changed("appearance.minTouchTarget", 200), changed("appearance.radius.pill", -1),
    changed("appearance.space.gap", 65), changed("appearance.shadow", {}),
  ]) {
    rejects(() => parseAegisUiEnvironment(rejected));
    rejects(() => parseAegisUiEnvelope(envelope("environment", rejected)));
  }
  // The failing field is named, so a Host can see what to fix.
  assert.throws(() => parseAegisUiEnvironment(changed("appearance.color.bg", "white")), error => error.path === "/appearance/color/bg");
});
