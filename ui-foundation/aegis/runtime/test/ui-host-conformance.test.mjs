// The shared `aegis-quickjs-ui` Host conformance set. The Android and iOS Host tests read copies of
// the same file (ui-foundation/surface/scripts/sync-mobile-test-fixtures.py). Its expectations are what the
// contract and this Host do; exceptions name where a mobile Host differs, so this test applies only
// exceptions written for "web". Host cases run through the real mountAegis on the fake Host page.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PROGRAM_RUNTIME_LIMITS } from "@littlepress/ui-foundation-contracts/aegis-runtime";
import {
  AEGIS_UI_HOST_LIMITS, parseAegisUiEnvelope, parseAegisUiRuntimeManifest,
} from "@littlepress/ui-foundation-contracts/aegis-ui-runtime";
import { bytes, hash, pause, eventually, launched, options, withClock, uiFixture } from "./support/fake-host.mjs";

const PLATFORM = "web";
const corpus = JSON.parse(await readFile(new URL("../../../surface/contracts/fixtures/aegis-ui-host-conformance.json", import.meta.url), "utf8"));
const plain = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const turns = async (count = 10) => { for (let index = 0; index < count; index++) await pause(); };

/** Whether this Host runs the case; the file must say why for a case it cannot reach. */
function exercised(entry, label = entry.name) {
  const reason = entry.not_exercised?.[PLATFORM];
  if (reason === undefined) return true;
  assert.ok(typeof reason === "string" && reason.trim(), `${label}: the file says why Web does not run it`);
  return false;
}

/** The case's expectation with this platform's exception applied. Every exception gives its reason. */
function expected(entry, base = entry.expect) {
  const exception = entry.exceptions?.[PLATFORM];
  if (!exception) return base;
  const { reason, ...fields } = exception;
  assert.ok(typeof reason === "string" && reason.trim(), `${entry.name}: the exception gives a reason`);
  return { ...base, ...fields };
}

function changed(base, changes) {
  const value = structuredClone(base);
  for (const change of changes) {
    const path = [...change.path];
    const last = path.pop();
    const target = path.reduce((node, part) => node[part], value);
    if (change.remove) delete target[last];
    else target[last] = structuredClone(change.value);
  }
  return value;
}

test("the shared limits are the contract's", () => {
  for (const [name, value] of Object.entries(corpus.limits)) {
    if (name in AEGIS_UI_HOST_LIMITS) assert.equal(AEGIS_UI_HOST_LIMITS[name], value, name);
  }
  // One file may not pass the shared asset schema's 5 MiB; the first-frame watchdog uses this constant.
  assert.equal(PROGRAM_RUNTIME_LIMITS.runtime_bytes, corpus.limits.asset_bytes);
  assert.equal(PROGRAM_RUNTIME_LIMITS.first_frame_ms, corpus.limits.first_frame_ms);
  // executable_request_ids and default_max_content_height are exercised by host cases.
});

test("manifest cases, read as the Host reads manifest.json", () => {
  for (const entry of corpus.manifest_cases) {
    const text = JSON.stringify(changed(corpus.manifest, entry.changes));
    let valid = true;
    try { parseAegisUiRuntimeManifest(text); } catch { valid = false; }
    assert.equal(valid, expected(entry, entry).valid, entry.name);
  }
});

test("envelope cases, checked as the Host checks each page message", () => {
  for (const entry of corpus.envelope_cases) {
    if (entry.data_bytes !== undefined) {
      assert.equal(bytes(JSON.stringify(entry.payload.data)).byteLength, entry.data_bytes, entry.name);
    }
    let valid = true;
    try { parseAegisUiEnvelope({ ...corpus.envelope_identity, kind: entry.kind, payload: entry.payload }); } catch { valid = false; }
    assert.equal(valid, expected(entry, entry).valid, entry.name);
  }
});

/** The file's host program, mounted with this fixture's verified runtime and source. */
function hostProgram(data, hostOptions = {}) {
  const host = corpus.host;
  data.artifact = { ...structuredClone(host.artifact), runtime: data.runtime, source: data.artifact.source };
  return options(data, {
    policy: {
      enabled: true, runtimes: [data.runtime], surfaceActions: host.surface_actions,
      registeredActions: host.registered_actions, clientEffects: host.client_effects, fallbackText: "Unavailable",
    },
    allowedOpenUrlOrigins: host.allowed_origins,
    stateBinding: {
      getSnapshot: () => structuredClone(host.state),
      subscribe: () => () => {},
      commitOutput: async () => structuredClone(host.state),
    },
    actions: Object.fromEntries(host.registered_actions.map(name => [name, {
      consequence: "none", decode: args => args, authorize: () => true,
      handle: async () => ({ status: "succeeded", value: null }), timeoutMs: 1000,
    }])),
    ...(hostOptions.max_content_height === undefined ? {} : { maxHeight: hostOptions.max_content_height }),
    ...(hostOptions.auto_height === undefined ? {} : { autoHeight: hostOptions.auto_height }),
  });
}

/** The codes each host case produced: its failure and the codes in its answers. */
const produced = new Map();

for (const entry of corpus.host_cases) {
  test(`host case ${entry.name}`, async () => {
    if (!exercised(entry)) return;
    const clock = withClock();
    const reports = [];
    const heights = [];
    const data = uiFixture();
    const config = { ...hostProgram(data, entry.host), onReport: report => reports.push(plain(report)), onContentSize: size => heights.push(size.height) };
    const app = await launched(data, config, false);
    try {
      for (const step of entry.steps) {
        if (step.send) {
          if (step.repeat === undefined) app.send(step.send, step.payload, step.request_id);
          else for (let index = 0; index < step.repeat; index++) app.send(step.send, step.payload, `${step.request_id}-${index}`);
          // Messages arrive in order but later; a Host step below must follow them, not overtake them.
          await turns(step.repeat === undefined ? 5 : 50);
        } else if (step.host === "pause") app.handle.pause();
        else if (step.host === "resume") app.handle.resume();
        else if (step.host === "wait") await clock.advance(step.ms);
        else assert.fail(`unknown step ${JSON.stringify(step)}`);
      }
      const expect = expected(entry);
      const answers = () => {
        const found = new Map();
        for (const message of app.received) {
          if (message.kind === "result" && !found.has(message.request_id)) found.set(message.request_id, plain(message.payload));
        }
        return found;
      };
      const failure = () => (app.statuses.at(-1)?.status === "failed" ? app.statuses.at(-1).code : null);
      await eventually(() => Object.entries(expect.answers ?? {}).every(([request, answer]) => answer === null || answers().has(request))
        && (expect.failed == null || failure() !== null));
      await turns();
      if ("answers" in expect) {
        for (const [request, answer] of Object.entries(expect.answers)) {
          if (answer === null) assert.equal(answers().has(request), false, `${request} is not answered yet`);
          else assert.deepEqual(answers().get(request), answer, `answer to ${request}`);
        }
      }
      if ("reports" in expect) assert.deepEqual(reports, expect.reports);
      if ("content_height" in expect) assert.equal(heights.at(-1) ?? null, expect.content_height);
      if ("failed" in expect) assert.equal(failure(), expect.failed);
      produced.set(entry.name, new Set([failure(), ...[...answers().values()].map(answer => answer.error?.code ?? answer.value?.code)]
        .filter(code => typeof code === "string")));
    } finally {
      app.handle.dispose();
      app.guestPort.close();
      clock.restore();
    }
  });
}

test("every failure code is produced by a host case, or the file says why not", () => {
  for (const entry of corpus.failure_codes) {
    if (!exercised(entry, entry.code)) continue;
    assert.ok(entry.cases.some(name => produced.get(name)?.has(entry.code)), `${entry.code} is produced by one of ${entry.cases}`);
  }
});

/** A runtime whose manifest lists one module, `scene3d.js`, with the bytes the case gives. */
function moduleProgram(listed, answer) {
  const data = uiFixture();
  const manifest = JSON.parse(new TextDecoder().decode(data.files["manifest.json"]));
  manifest.modules = [{ asset_key: "scene3d.js", media_type: "text/javascript", size_bytes: listed.byteLength, sha256: hash(listed) }];
  data.files["manifest.json"] = bytes(JSON.stringify(manifest));
  data.runtime = { ...data.runtime, manifest_sha256: hash(data.files["manifest.json"]) };
  data.artifact.runtime = data.runtime;
  const reads = { count: 0, loaded: false };
  const failures = [];
  const config = {
    policy: { ...options(data).policy, runtimes: [data.runtime] },
    readRuntimeAsset: async (_runtime, key) => {
      if (reads.loaded) reads.count++;
      if (!reads.loaded && key in data.files) return data.files[key];
      return answer();
    },
    onModuleFailure: failure => failures.push(failure),
  };
  return { data, config, reads, failures };
}

const bytesOf = spec => (spec.text !== undefined ? bytes(spec.text) : Uint8Array.from(Buffer.from(spec.hex, "hex")));
const nonceOf = app => new URL(app.frame.src).hash.match(/nonce=([^&]+)/)[1];

test("module cases, asked for by the page and read through the Host", async () => {
  for (const entry of corpus.module_cases) {
    if (!exercised(entry)) continue;
    const answer = () => {
      if (entry.reader.fails) throw new Error("missing");
      return bytesOf(entry.reader);
    };
    const { data, config, reads, failures } = moduleProgram(bytesOf(entry.listed), answer);
    const app = await launched(data, config, false);
    try {
      reads.loaded = true;
      app.guestPort.postMessage({ type: "lp-module-request", nonce: nonceOf(app), asset_key: entry.request });
      const reply = () => app.received.find(message => message.type === "lp-module");
      await eventually(() => reply() && (reply().source !== null || failures.length));
      const expect = expected(entry);
      assert.equal(reply()?.asset_key, entry.request, entry.name);
      assert.equal(reply()?.source, expect.source, `${entry.name}: source`);
      assert.deepEqual(failures, expect.failure === null ? [] : [{ module: entry.request, code: expect.failure }], `${entry.name}: failure`);
      if (expect.reads !== undefined) assert.equal(reads.count, expect.reads, `${entry.name}: reads`);
    } finally {
      app.handle.dispose();
      app.guestPort.close();
    }
  }
});

test("module request cases: only the page's own request is answered", async () => {
  for (const entry of corpus.module_request_cases) {
    if (!exercised(entry)) continue;
    const listed = bytes("globalThis.scene = 1;");
    const { data, config } = moduleProgram(listed, () => listed);
    const app = await launched(data, config, false);
    try {
      const request = Object.fromEntries(Object.entries(entry.request).map(([key, value]) =>
        [key, key === "nonce" && value === "$nonce" ? nonceOf(app) : value]));
      app.guestPort.postMessage(request);
      const answered = () => app.received.some(message => message.type === "lp-module");
      await eventually(answered, expected(entry).answered ? 5_000 : 200);
      assert.equal(answered(), expected(entry).answered, entry.name);
    } finally {
      app.handle.dispose();
      app.guestPort.close();
    }
  }
});
