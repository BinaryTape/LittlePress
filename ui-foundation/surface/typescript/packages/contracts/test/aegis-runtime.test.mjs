import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  PROGRAM_RUNTIME_LIMITS, AegisRuntimeError,
  parseAegisRuntimeManifest, parseAegisEnvelope, parseAegisFrame,
  parseAegisState, parseAegisInput, parseAegisActionOutcome,
} from "@littlepress/ui-foundation-contracts/aegis-runtime";

const corpus = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/aegis-runtime-conformance.json", import.meta.url), "utf8"));
const parsers = {
  manifest: parseAegisRuntimeManifest, envelope: parseAegisEnvelope,
  frame: parseAegisFrame, state: parseAegisState,
  input: parseAegisInput, action_outcome: parseAegisActionOutcome,
};
const clone = (value) => structuredClone(value);
const plain = (value) => JSON.parse(JSON.stringify(value));

test("public runtime limits expose the R1 host and worker budgets", () => {
  assert.equal(PROGRAM_RUNTIME_LIMITS.message_bytes, 32768);
  assert.equal(PROGRAM_RUNTIME_LIMITS.runtime_bytes, 5242880);
  assert.equal(PROGRAM_RUNTIME_LIMITS.worker_timeout_ms, 700);
  assert.equal(PROGRAM_RUNTIME_LIMITS.first_frame_ms, 10000);
  assert.equal(PROGRAM_RUNTIME_LIMITS.action_pending, 32);
  assert.equal(PROGRAM_RUNTIME_LIMITS.invocation_records, 256);
  assert.deepEqual(Object.keys(PROGRAM_RUNTIME_LIMITS).sort(), [
    "manifest_bytes", "runtime_bytes", "message_bytes", "container_depth",
    "frame_primitives", "frame_targets", "coordinate", "canvas_pixels",
    "heap_bytes", "stack_bytes", "initialization_ms", "evaluation_ms",
    "promise_jobs", "messages_per_turn", "worker_timeout_ms", "first_frame_ms",
    "action_pending", "invocation_records",
  ].sort());
});

for (const [name, parser] of Object.entries(parsers)) {
  test(`${name} accepts object and bounded JSON text`, () => {
    assert.deepEqual(plain(parser(clone(corpus[name]))), corpus[name]);
    assert.deepEqual(plain(parser(JSON.stringify(corpus[name]))), corpus[name]);
  });
}

test("envelope validates each kind's payload, including both result branches", () => {
  const payloads = {
    ready: {}, pause: {}, resume: {}, dispose: {},
    state: corpus.state,
    set_output: { name: "selectedDeviceId", value: "device-1", expected_revision: 3 },
    invoke: { name: "device.open", args: { id: "device-1" }, invocation_id: "invoke-1" },
    client_effect: { name: "openUrl", url: "https://example.com" },
    first_frame: { state_revision: 3 }, failed: { code: "engine_failed" },
    result: { ok: false, error: { code: "denied" } },
  };
  for (const [kind, payload] of Object.entries(payloads)) {
    assert.deepEqual(plain(parseAegisEnvelope({ ...corpus.envelope, kind, payload }).payload), payload);
  }
  assert.deepEqual(plain(parseAegisEnvelope({ ...corpus.envelope, kind: "result", payload: { ok: true, value: { accepted: true } } }).payload),
    { ok: true, value: { accepted: true } });
  for (const payload of [
    { name: "device.open" }, { name: "openUrl", url: "https://example.com", html: "PRIVATE-VALUE" },
    { ok: 1, value: null }, { ok: false, error: { code: "bad\n" } },
  ]) {
    const kind = "ok" in payload ? "result" : "name" in payload && payload.name === "openUrl" ? "client_effect" : "invoke";
    assert.throws(() => parseAegisEnvelope({ ...corpus.envelope, kind, payload }), AegisRuntimeError);
  }
});

test("manifest rejects wrong roles, total size and unknown keys", () => {
  for (const edit of [
    (value) => { value.assets.bootstrap_html.asset_key = "wrong.html"; },
    (value) => { value.assets.worker_script.size_bytes = PROGRAM_RUNTIME_LIMITS.runtime_bytes; },
    (value) => { value.assets.worker_script.extra = "PRIVATE-VALUE"; },
  ]) {
    const value = clone(corpus.manifest); edit(value);
    assert.throws(() => parseAegisRuntimeManifest(value), (error) => {
      assert.equal(error.code, "invalid_runtime_manifest");
      assert.ok(!String(error).includes("PRIVATE-VALUE"));
      return true;
    });
  }
});

test("frames enforce primitive rules, target identity and drawing budget", () => {
  for (const edit of [
    (value) => { value.primitives[0].color = "url(private)"; },
    (value) => { value.primitives[1].size = 49; },
    (value) => { value.targets.push(clone(value.targets[0])); },
    (value) => { value.targets[0].width = 0; },
    (value) => { value.primitives = Array.from({ length: 501 }, () => clone(value.primitives[0])); },
  ]) {
    const value = clone(corpus.frame); edit(value);
    assert.throws(() => parseAegisFrame(value), AegisRuntimeError);
  }
});

test("frames require readable summaries and target labels", () => {
  for (const entry of corpus.frame_text_cases) {
    const frame = clone(corpus.frame);
    for (const change of entry.changes) {
      let parent = frame;
      for (const part of change.path.slice(0, -1)) parent = parent[part];
      parent[change.path.at(-1)] = change.value;
    }
    if (entry.valid) assert.deepEqual(plain(parseAegisFrame(frame)), frame, entry.name);
    else assert.throws(() => parseAegisFrame(frame), AegisRuntimeError, entry.name);
  }
});

test("state, input and outcome reject invalid values and preserve stable errors", () => {
  const state = clone(corpus.state); state.revision = true;
  assert.throws(() => parseAegisState(state), AegisRuntimeError);
  const input = clone(corpus.input); input.dx = NaN;
  assert.throws(() => parseAegisInput(input), AegisRuntimeError);
  for (const outcome of [
    { status: "cancelled" }, { status: "rejected", code: "denied" },
    { status: "failed", code: "handler_failed" }, { status: "unknown", code: "timeout" },
  ]) assert.deepEqual(plain(parseAegisActionOutcome(outcome)), outcome);
  for (const outcome of [{ status: "succeeded" }, { status: "failed", code: "PRIVATE-VALUE\n" }]) {
    assert.throws(() => parseAegisActionOutcome(outcome), (error) => {
      assert.ok(!String(error).includes("PRIVATE-VALUE"));
      assert.equal(Object.keys(error).sort().join(","), "code,name,path,rule");
      return true;
    });
  }
});

test("no getters, toJSON, cycles, nonfinite values or excessive depth enter parsing", () => {
  let called = 0;
  const getter = clone(corpus.state);
  Object.defineProperty(getter.inputs, "secret", { enumerable: true, get() { called++; return "PRIVATE-VALUE"; } });
  const toJSON = clone(corpus.state);
  Object.defineProperty(toJSON.inputs, "toJSON", { value() { called++; return {}; } });
  const arrayToJSON = clone(corpus.state);
  Object.defineProperty(arrayToJSON.inputs.devices, "toJSON", { value() { called++; return []; } });
  const cyclic = clone(corpus.state); cyclic.inputs.devices.push(cyclic);
  let deep = {}; for (let index = 0; index < 33; index++) deep = { next: deep };
  const oversize = clone(corpus.state); oversize.inputs.devices = "x".repeat(32769);
  for (const value of [getter, toJSON, arrayToJSON, cyclic, { revision: 0, inputs: { nested: deep } }, oversize]) {
    assert.throws(() => parseAegisState(value), AegisRuntimeError);
  }
  assert.equal(called, 0);
});

test("public parser works with string code generation disabled", () => {
  const code = `
    import { parseAegisEnvelope } from '@littlepress/ui-foundation-contracts/aegis-runtime';
    const value = ${JSON.stringify(corpus.envelope)};
    if (parseAegisEnvelope(value).kind !== 'state') throw new Error('invalid');
    console.log('ready');
  `;
  const output = execFileSync(process.execPath,
    ["--disallow-code-generation-from-strings", "--input-type=module", "-e", code], { encoding: "utf8" });
  assert.equal(output.trim(), "ready");
});
