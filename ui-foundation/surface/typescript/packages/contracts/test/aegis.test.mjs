import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { prepareAegisArtifact } from "@littlepress/ui-foundation-contracts/aegis";

const corpus = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/aegis-conformance.json", import.meta.url), "utf8"));
const schema = JSON.parse(await readFile(new URL("../../../../contracts/schema/aegis-contracts.json", import.meta.url), "utf8"));
const schemaValid = new Ajv2020({ strict: true, strictSchema: false }).compile(schema);
const bytes = new TextEncoder().encode(corpus.source_text);
const digest = (data) => createHash("sha256").update(data).digest("hex");
function options() {
  return {
    artifact: structuredClone(corpus.artifact),
    policy: {
      enabled: true,
      runtimes: [structuredClone(corpus.artifact.runtime)],
      surfaceActions: ["device.open"], registeredActions: ["device.open"], clientEffects: ["openUrl"],
      fallbackText: "Host fallback",
    },
    readSource: async () => bytes,
  };
}
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

for (const entry of corpus.cases) {
  test(`program conformance: ${entry.name}`, async () => {
    const input = options();
    for (const change of entry.changes) {
      let parent = input.artifact;
      for (const part of change.path.slice(0, -1)) parent = parent[part];
      parent[change.path.at(-1)] = structuredClone(change.value);
    }
    assert.equal(schemaValid(input.artifact), entry.valid);
    let reads = 0;
    input.readSource = async () => { reads++; return bytes; };
    const result = await prepareAegisArtifact(input);
    assert.equal(result.status === "ready", entry.valid);
    assert.equal(reads, entry.valid ? 1 : 0);
  });
}

test("public entry verifies the requested bytes without executing them", async () => {
  const input = options();
  input.artifact = JSON.stringify(input.artifact);
  input.readSource = async (key, config) => {
    assert.equal(key, "devices.js");
    assert.equal(config.maxBytes, 1048576);
    assert.equal(config.signal.aborted, false);
    return bytes;
  };
  const result = await prepareAegisArtifact(input);
  assert.equal(result.status, "ready");
  assert.equal(result.sourceText, corpus.source_text);
  assert.equal(digest(bytes), result.artifact.source.sha256);
  assert.equal(globalThis.__programAdmissionExecuted, undefined);
});

test("program admission works when string code generation is disabled", () => {
  const code = `
    import { prepareAegisArtifact } from '@littlepress/ui-foundation-contracts/aegis';
    const corpus = ${JSON.stringify(corpus)};
    const result = await prepareAegisArtifact({
      artifact: corpus.artifact,
      policy: { enabled:true, runtimes:[corpus.artifact.runtime], surfaceActions:['device.open'], registeredActions:['device.open'], clientEffects:['openUrl'], fallbackText:'Fallback' },
      readSource: async () => new TextEncoder().encode(corpus.source_text),
    });
    if (result.status !== 'ready') throw new Error('Admission failed');
    console.log(result.status);
  `;
  const output = execFileSync(process.execPath, ["--disallow-code-generation-from-strings", "--input-type=module", "-e", code], { encoding: "utf8" });
  assert.equal(output.trim(), "ready");
});

test("disabled, incompatible or unauthorized programs do not read source", async () => {
  const cases = [
    ["disabled", (input) => { input.policy.enabled = false; input.artifact = null; }],
    ["unsupported_schema", (input) => { input.artifact.schema_version = "2.0"; }],
    ["unsupported_bridge", (input) => { input.artifact.bridge_version = 2; }],
    ["runtime_not_allowed", (input) => { input.artifact.runtime.version = "2.0.0"; }],
    ["runtime_not_allowed", (input) => { input.artifact.runtime.manifest_sha256 = "2".repeat(64); }],
    ["missing_action", (input) => { input.policy.surfaceActions = []; }],
    ["missing_action", (input) => { input.policy.registeredActions = []; }],
    ["missing_client_effect", (input) => { input.policy.clientEffects = []; }],
  ];
  for (const [reason, modify] of cases) {
    const input = options(); modify(input);
    let reads = 0;
    input.readSource = async () => { reads++; return bytes; };
    const result = await prepareAegisArtifact(input);
    assert.equal(reads, 0);
    assert.equal(result.status, "fallback");
    assert.equal(result.reason, reason);
    assert.equal(result.fallbackText, ["disabled", "unsupported_schema", "unsupported_bridge"].includes(reason)
      ? "Host fallback" : corpus.artifact.fallback.text);
  }
});

test("invalid JSON, getters and resource overruns are rejected before I/O", async () => {
  const cyclic = {}; cyclic.loop = cyclic;
  let deep = {}; for (let index = 0; index < 33; index++) deep = { next: deep };
  let getterCalls = 0;
  const getter = {}; Object.defineProperty(getter, "schema_version", { enumerable: true, get() { getterCalls++; return "1.0"; } });
  for (const artifact of [cyclic, deep, getter, "{", "x".repeat(65537), { value: NaN }, { value: "\ud800" }, { value: () => 1 }]) {
    const input = options(); input.artifact = artifact;
    input.readSource = async () => { assert.fail("invalid input read source"); };
    const result = await prepareAegisArtifact(input);
    assert.equal(result.status, "failed"); assert.equal(result.error.code, "invalid_artifact");
    assert.equal(result.fallbackText, "Host fallback");
  }
  assert.equal(getterCalls, 0);
  const input = options();
  input.artifact.inputs = Object.fromEntries(Array.from({ length: 65 }, (_, index) => [`port${index}`, { type: "json", nullable: true }]));
  assert.equal((await prepareAegisArtifact(input)).error.code, "invalid_artifact");
});

test("length, SHA-256, UTF-8, Host budgets and read failures produce stable errors", async () => {
  const cases = [
    ["source_too_large", (input) => { input.policy.maxSourceBytes = bytes.length - 1; }],
    ["invalid_policy", (input) => { delete input.policy.fallbackText; }],
    ["invalid_policy", (input) => { input.policy.maxSourceBytes = 1048577; }],
    ["invalid_policy", (input) => { input.policy.sourceTimeoutMs = 10001; }],
    ["source_length_mismatch", (input) => { input.readSource = async () => bytes.slice(1); }],
    ["source_hash_mismatch", (input) => { input.artifact.source.sha256 = "0".repeat(64); }],
    ["source_encoding", (input) => {
      const invalid = new Uint8Array([0xc3, 0x28]);
      input.artifact.source = { ...input.artifact.source, size_bytes: 2, sha256: digest(invalid) };
      input.readSource = async () => invalid;
    }],
    ["source_read_failed", (input) => { input.readSource = async () => { throw new Error("PRIVATE-CREDENTIAL"); }; }],
    ["source_read_failed", (input) => { input.readSource = async () => "not bytes"; }],
    ["source_too_large", (input) => { input.readSource = async () => new Uint8Array(1048577); }],
  ];
  for (const [code, modify] of cases) {
    const input = options(); modify(input);
    const result = await prepareAegisArtifact(input);
    assert.equal(result.status, "failed"); assert.equal(result.error.code, code);
    assert.ok(!JSON.stringify(result).includes("PRIVATE-CREDENTIAL"));
  }
});

test("unknown keys do not expose business values, while known field paths stay actionable", async () => {
  for (const parent of ["", "inputs", "outputs", "source", "inputs/selectedDeviceId"]) {
    const input = options();
    let target = input.artifact;
    for (const part of parent.split("/").filter(Boolean)) target = target[part];
    target["CUSTOMER_SECRET_123/"] = { type: "json", nullable: false };
    let reads = 0;
    input.readSource = async () => { reads++; return bytes; };
    const result = await prepareAegisArtifact(input);
    assert.equal(result.error.code, "invalid_artifact");
    assert.equal(result.error.issues[0].path, parent ? `/${parent}` : "");
    assert.equal(reads, 0);
    assert.ok(!JSON.stringify(result).includes("CUSTOMER_SECRET_123"));
    assert.ok(result.error.issues[0].message.length > 20);
  }
  const input = options();
  input.artifact.inputs.selectedDeviceId.nullable = "PRIVATE-VALUE";
  const result = await prepareAegisArtifact(input);
  assert.equal(result.error.issues[0].path, "/inputs/selectedDeviceId/nullable");
  assert.match(result.error.issues[0].message, /boolean/);
  assert.ok(!JSON.stringify(result).includes("PRIVATE-VALUE"));
});

test("caller mutation cannot change the admitted artifact while reading", async () => {
  const input = options(), read = deferred();
  input.readSource = () => read.promise;
  const pending = prepareAegisArtifact(input);
  input.artifact.source.sha256 = "0".repeat(64);
  input.artifact.runtime.manifest_sha256 = "0".repeat(64);
  read.resolve(bytes);
  const result = await pending;
  assert.equal(result.status, "ready");
  assert.deepEqual(JSON.parse(JSON.stringify(result.artifact)), corpus.artifact);
});

test("a reused source buffer cannot change bytes during asynchronous hashing", async (t) => {
  const input = options(), returned = bytes.slice();
  const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle, "digest", (algorithm, data) => {
    returned.fill(0);
    return originalDigest(algorithm, data);
  });
  input.readSource = async () => returned;
  const result = await prepareAegisArtifact(input);
  assert.equal(result.status, "ready");
  assert.equal(result.sourceText, corpus.source_text);
});

for (const mode of ["cancel", "timeout"]) {
  test(`${mode} settles once and discards late success or rejection`, async () => {
    for (const late of ["resolve", "reject"]) {
      const input = options(), read = deferred(), controller = new AbortController();
      input.signal = controller.signal; input.policy.sourceTimeoutMs = 25;
      let readSignal, completions = 0;
      input.readSource = (_key, config) => { readSignal = config.signal; return read.promise; };
      const pending = prepareAegisArtifact(input).then((result) => { completions++; return result; });
      if (mode === "cancel") controller.abort();
      const result = await pending;
      assert.equal(result.error.code, mode === "cancel" ? "cancelled" : "source_timeout");
      assert.equal(readSignal.aborted, true);
      if (late === "resolve") read.resolve(bytes); else read.reject(new Error("PRIVATE-LATE-ERROR"));
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(completions, 1); assert.equal((await pending).status, "failed");
    }
  });
}

test("pre-cancelled input does not read; abort callback cannot win with ready", async () => {
  const controller = new AbortController(); controller.abort();
  const input = options(); input.signal = controller.signal;
  input.readSource = async () => { assert.fail("pre-cancelled read"); };
  assert.equal((await prepareAegisArtifact(input)).error.code, "cancelled");
  const next = options(), active = new AbortController(); next.signal = active.signal;
  next.readSource = (_key, { signal }) => new Promise((resolve) => {
    signal.addEventListener("abort", () => resolve(bytes), { once: true });
  });
  const pending = prepareAegisArtifact(next); active.abort();
  assert.equal((await pending).error.code, "cancelled");
});
