import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { test } from "node:test";
import { mountAegis, prewarmAegisRuntime, releasePrewarmedAegisRuntime } from "../dist/index.js";
import { loadRuntime, readRuntimeModule } from "../dist/web/assets.js";
import { bytes, hash, pause, eventually, hostDocument, fixture, options, launched, resultFor, withClock, uiFixture } from "./support/fake-host.mjs";

test("disabled admission leaves source, manifest, and iframe untouched", async () => {
  const data = fixture();
  const { element } = hostDocument();
  const statuses = [];
  let reads = 0;
  const config = options(data, {
    policy: { ...options(data).policy, enabled: false },
    readSource: async () => { reads++; throw Error("must not read"); },
    readRuntimeAsset: async () => { reads++; throw Error("must not read"); },
    onStatus: status => statuses.push(status),
  });
  const handle = mountAegis(element, config);
  await pause();
  assert.equal(reads, 0);
  assert.equal(element.children[0].children.some(child => child.tagName === "iframe"), false);
  assert.equal(statuses.at(-1).status, "fallback");
  handle.dispose();
});

test("disabled and unsupported admission show fallback without crypto or asset reads", async () => {
  const data = fixture();
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: undefined });
  try {
    for (const policyChange of [{ enabled: false }, { surfaceActions: [] }]) {
      const { element } = hostDocument();
      const statuses = [];
      let reads = 0;
      const policy = { ...options(data).policy, ...policyChange };
      const handle = mountAegis(element, options(data, {
        policy,
        readSource: async () => { reads++; throw Error("unexpected source read"); },
        readRuntimeAsset: async () => { reads++; throw Error("unexpected runtime read"); },
        onStatus: value => statuses.push(value),
      }));
      handle.pause();
      handle.resume();
      for (let index = 0; index < 30 && statuses.at(-1)?.status !== "fallback"; index++) await pause();
      assert.equal(statuses.at(-1)?.status, "fallback");
      assert.equal(reads, 0);
      assert.equal(element.children[0].children.some(child => child.tagName === "iframe"), false);
      handle.dispose();
    }
  } finally {
    if (original) Object.defineProperty(globalThis, "crypto", original);
    else delete globalThis.crypto;
  }
});

test("admitted execution still requires cryptographic entropy", async () => {
  const data = fixture();
  const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
  Object.defineProperty(globalThis, "crypto", { configurable: true, value: { subtle: webcrypto.subtle } });
  try {
    const { element } = hostDocument();
    const statuses = [];
    let sourceReads = 0;
    let runtimeReads = 0;
    const handle = mountAegis(element, options(data, {
      readSource: async () => { sourceReads++; return data.source; },
      readRuntimeAsset: async () => { runtimeReads++; throw Error("unexpected runtime read"); },
      onStatus: value => statuses.push(value),
    }));
    for (let index = 0; index < 30 && statuses.at(-1)?.status !== "failed"; index++) await pause();
    assert.deepEqual(statuses.at(-1), { status: "failed", code: "crypto_unavailable" });
    assert.equal(sourceReads, 1);
    assert.equal(runtimeReads, 0);
    assert.equal(element.children[0].children.some(child => child.tagName === "iframe"), false);
    handle.dispose();
  } finally {
    if (original) Object.defineProperty(globalThis, "crypto", original);
    else delete globalThis.crypto;
  }
});

test("altered runtime bytes fail before a frame exists", async () => {
  const data = fixture();
  data.files["worker.js"] = bytes("attack");
  const { element } = hostDocument();
  const statuses = [];
  const handle = mountAegis(element, options(data, { onStatus: value => statuses.push(value) }));
  for (let i = 0; i < 20 && statuses.at(-1)?.status === "loading"; i++) await pause();
  assert.equal(statuses.at(-1)?.code, "asset_hash_mismatch");
  assert.equal(element.children[0].children.some(child => child.tagName === "iframe"), false);
  const retry = element.children[0].children.find(child => child.tagName === "button");
  assert.equal(retry?.style.minHeight, "44px");
  assert.equal(retry?.style.minWidth, "44px");
  handle.dispose();
});

test("manifest hash mismatch prevents all asset reads", async () => {
  const data = fixture();
  let reads = 0;
  const bad = { ...data.artifact, runtime: { ...data.runtime, manifest_sha256: "0".repeat(64) } };
  await assert.rejects(loadRuntime({ readRuntimeAsset: async (_runtime, key) => {
    reads++;
    return data.files[key];
  } }, bad, new AbortController().signal), { code: "manifest_hash_mismatch" });
  assert.equal(reads, 1);
});

test("HTTP bootstrap is limited to distinct loopback origins", async () => {
  const data = fixture();
  for (const bootstrapUrl of [
    "http://localhost:4173/bootstrap.html",
    "http://127.0.0.1:4173/bootstrap.html",
    "http://[::1]:4173/bootstrap.html",
  ]) {
    const { element } = hostDocument();
    const handle = mountAegis(element, options(data, { bootstrapUrl }));
    for (let i = 0; i < 20 && !element.children[0].children.some(child => child.tagName === "iframe"); i++) await pause();
    assert.ok(element.children[0].children.some(child => child.tagName === "iframe"), bootstrapUrl);
    handle.dispose();
  }
  for (const bootstrapUrl of [
    "http://runtime.example/bootstrap.html",
    "http://localhost.evil.example/bootstrap.html",
    "https://host.example/bootstrap.html",
  ]) {
    const { element } = hostDocument();
    let runtimeReads = 0;
    const statuses = [];
    const handle = mountAegis(element, options(data, {
      bootstrapUrl,
      readRuntimeAsset: async () => { runtimeReads++; throw Error("must not read"); },
      onStatus: value => statuses.push(value),
    }));
    for (let i = 0; i < 20 && statuses.at(-1)?.status === "loading"; i++) await pause();
    assert.equal(statuses.at(-1)?.code, "invalid_bootstrap_url", bootstrapUrl);
    assert.equal(runtimeReads, 0, bootstrapUrl);
    handle.dispose();
  }
});

test("Chinese controls and iframe sizing follow the Host locale", async () => {
  const data = fixture();
  const { element } = hostDocument();
  const handle = mountAegis(element, options(data, {
    environment: { theme: "light", locale: "zh-Hans", reducedMotion: false },
  }));
  assert.equal(element.children[0].children[0].textContent, "正在加载程序…");
  let frame;
  for (let i = 0; i < 20; i++) {
    frame = element.children[0].children.find(child => child.tagName === "iframe");
    if (frame) break;
    await pause();
  }
  assert.equal(frame.title, "交互式程序");
  assert.equal(frame.style.width, "100%");
  assert.equal(frame.style.minHeight, "480px");
  handle.dispose();
});

test("manual pause survives visibility and page freeze transitions", async () => {
  const data = fixture();
  const { doc, win, element } = hostDocument();
  const statuses = [];
  const handle = mountAegis(element, options(data, { onStatus: value => statuses.push(value) }));
  for (let i = 0; i < 20 && !element.children[0].children.some(child => child.tagName === "iframe"); i++) await pause();
  handle.pause();
  assert.equal(statuses.at(-1).status, "suspended");
  doc.visibilityState = "hidden";
  doc.emit("visibilitychange");
  doc.visibilityState = "visible";
  doc.emit("visibilitychange");
  assert.equal(statuses.at(-1).status, "suspended");
  handle.resume();
  assert.equal(statuses.at(-1).status, "loading");
  doc.emit("freeze");
  assert.equal(statuses.at(-1).status, "suspended");
  doc.emit("resume");
  assert.equal(statuses.at(-1).status, "loading");
  handle.dispose();
});

test("more than 4096 control frames keep a healthy attempt executable", async () => {
  const app = await launched(fixture());
  try {
    app.send("ready", {}, "runner-ready");
    app.send("first_frame", { state_revision: 0 }, "initial-frame");
    for (let index = 0; index < 4100; index++) {
      app.send("first_frame", { state_revision: 0 }, `control-${index}`);
    }
    app.send("invoke", { name: "device.open", args: {}, invocation_id: "after-controls" }, "after-controls");
    assert.deepEqual((await resultFor(app.received, "after-controls")).payload.value,
      { status: "cancelled" });
    assert.equal(app.statuses.at(-1).status, "ready");
  } finally {
    app.handle.dispose();
    app.guestPort.close();
  }
});

test("executable request IDs are shared across kinds", async () => {
  let commits = 0;
  const data = fixture();
  const binding = options(data).stateBinding;
  const app = await launched(data, { stateBinding: {
    ...binding,
    commitOutput: () => { commits++; return { revision: 1, inputs: { selected: "B" } }; },
  } });
  try {
    app.send("invoke", { name: "device.open", args: {}, invocation_id: "one-action" }, "shared-request");
    assert.deepEqual((await resultFor(app.received, "shared-request")).payload.value,
      { status: "cancelled" });
    app.send("set_output", { name: "selected", value: "B", expected_revision: 0 }, "shared-request");
    for (let index = 0; index < 30 && app.statuses.at(-1).status !== "failed"; index++) await pause();
    assert.deepEqual(app.statuses.at(-1), { status: "failed", code: "request_conflict" });
    assert.equal(commits, 0);
  } finally {
    app.handle.dispose();
    app.guestPort.close();
  }
});

test("paused RPCs reply without execution while submitted invocation results survive", async () => {
  const data = fixture();
  data.artifact.client_effects = ["openUrl"];
  let commits = 0;
  let authorizations = 0;
  let handles = 0;
  let finishHandle;
  const config = options(data);
  config.policy.clientEffects = ["openUrl"];
  config.allowedOpenUrlOrigins = ["https://docs.example"];
  config.stateBinding.commitOutput = () => { commits++; return { revision: 1, inputs: { selected: "B" } }; };
  config.actions = { "device.open": {
    consequence: "none", decode: args => args,
    authorize: () => { authorizations++; return true; },
    handle: () => { handles++; return new Promise(resolve => { finishHandle = resolve; }); },
    timeoutMs: 1000,
  } };
  const app = await launched(data, config);
  try {
    app.send("invoke", { name: "device.open", args: {}, invocation_id: "submitted" }, "submitted-1");
    for (let index = 0; index < 30 && !finishHandle; index++) await pause();
    assert.equal(handles, 1);
    app.handle.pause();
    app.send("set_output", { name: "selected", value: "B", expected_revision: 0 }, "paused-output");
    app.send("invoke", { name: "device.open", args: {}, invocation_id: "new" }, "paused-invoke");
    app.send("client_effect", { name: "openUrl", url: "https://docs.example/guide" }, "paused-effect");
    app.send("invoke", { name: "device.open", args: {}, invocation_id: "submitted" }, "submitted-2");
    assert.equal((await resultFor(app.received, "paused-output")).payload.error.code, "paused");
    assert.deepEqual((await resultFor(app.received, "paused-invoke")).payload.value,
      { status: "rejected", code: "paused" });
    assert.equal((await resultFor(app.received, "paused-effect")).payload.error.code, "paused");
    assert.equal(commits, 0);
    assert.equal(authorizations, 1);
    assert.equal(handles, 1);
    assert.equal(app.element.children[0].children.some(child => child.className === "littlepress-program-confirmation"), false);
    finishHandle({ status: "succeeded", value: "opened" });
    assert.deepEqual((await resultFor(app.received, "submitted-1")).payload.value,
      { status: "succeeded", value: "opened" });
    assert.deepEqual((await resultFor(app.received, "submitted-2")).payload.value,
      { status: "succeeded", value: "opened" });
  } finally {
    app.handle.dispose();
    app.guestPort.close();
  }
});

test("an invocation ID executes once and an old epoch cannot invoke again", async () => {
  const data = fixture();
  const { element, win } = hostDocument();
  let calls = 0;
  const statuses = [];
  const handle = mountAegis(element, options(data, {
    onStatus: value => statuses.push(value),
    actions: {
      "device.open": {
        consequence: "none", decode: args => args,
        authorize: async () => true,
        handle: async () => { calls++; return { status: "succeeded", value: "opened" }; },
        timeoutMs: 1000,
      },
    },
  }));
  let frame;
  for (let i = 0; i < 20; i++) {
    frame = element.children[0].children.find(child => child.tagName === "iframe");
    if (frame) break;
    await pause();
  }
  assert.ok(frame);
  assert.equal(frame.style.width, "100%");
  assert.equal(frame.style.opacity, "0", "Unpainted controls must not flash during startup");
  assert.equal(frame.inert, true);
  assert.equal(frame["aria-hidden"], "true");
  assert.equal(frame.style.pointerEvents, "none");
  const loading = element.children[0].children.find(child => child.tagName === "p");
  assert.equal(loading?.textContent, "Loading program…");
  let guestPort;
  frame.sent = (_message, _origin, ports) => { guestPort = ports[0]; };
  win.emit("message", { source: frame.contentWindow, origin: "null", data: {
    type: "lp-bootstrap-ready", nonce: new URL(frame.src).hash.match(/nonce=([^&]+)/)[1], bridge_version: 1,
  } });
  assert.ok(guestPort);
  const received = [];
  guestPort.onmessage = event => received.push(event.data);
  for (let i = 0; i < 20 && !received.some(message => message.type === "lp-launch"); i++) await pause();
  const identity = received.find(message => message.type === "lp-launch").identity;
  const send = (kind, payload, request_id, execution_epoch = identity.execution_epoch) => guestPort.postMessage({
    bridge_version: 1, instance_id: identity.instance_id, session_id: identity.session_id,
    execution_epoch, request_id, kind, payload,
  });
  send("ready", {}, "ready-1");
  send("invoke", { name: "device.open", args: { deviceId: "A" }, invocation_id: "open-1" }, "invoke-1");
  send("invoke", { name: "device.open", args: { deviceId: "A" }, invocation_id: "open-1" }, "invoke-2");
  for (let i = 0; i < 20 && received.filter(message => message.kind === "result").length < 2; i++) await pause();
  assert.equal(calls, 1);
  assert.equal(received.filter(message => message.kind === "result").length, 2);
  assert.equal(statuses.at(-1).status, "loading");
  assert.equal(frame.style.opacity, "0", "Runner readiness alone must not reveal the iframe");
  send("first_frame", { state_revision: 1 }, "stale-frame");
  await pause();
  assert.equal(frame.style.opacity, "0", "A frame for a different state must stay hidden");
  send("first_frame", { state_revision: 0 }, "frame-1");
  for (let i = 0; i < 20 && statuses.at(-1).status !== "ready"; i++) await pause();
  assert.equal(statuses.at(-1).status, "ready");
  assert.equal(frame.style.opacity, "1");
  assert.equal(frame.inert, false);
  assert.equal(frame["aria-hidden"], "false");
  assert.equal(frame.style.pointerEvents, "auto");
  assert.equal(loading.removed, true);
  assert.equal(frame.removed, undefined, "Revealing the frame must preserve its browsing context");
  send("invoke", { name: "device.open", args: { deviceId: "B" }, invocation_id: "open-1" }, "invoke-3");
  await pause();
  assert.equal(calls, 1);
  assert.equal(received.find(message => message.request_id === "invoke-3")?.payload.value.code, "invocation_conflict");
  send("invoke", { name: "device.open", args: { deviceId: "A" }, invocation_id: "open-2" }, "invoke-4", identity.execution_epoch - 1);
  await pause();
  assert.equal(calls, 1);
  handle.dispose();
  guestPort.close();
});

test("a sparse Host action outcome fails within the message budget", async () => {
  const data = fixture();
  const { element, win } = hostDocument();
  let calls = 0;
  const sparse = [];
  sparse.length = 2 ** 30;
  const handle = mountAegis(element, options(data, {
    actions: { "device.open": {
      consequence: "none", decode: args => args, authorize: () => true,
      handle: async () => { calls++; return { status: "succeeded", value: sparse }; }, timeoutMs: 1000,
    } },
  }));
  let frame;
  for (let i = 0; i < 20; i++) {
    frame = element.children[0].children.find(child => child.tagName === "iframe");
    if (frame) break;
    await pause();
  }
  let guestPort;
  frame.sent = (_message, _origin, ports) => { guestPort = ports[0]; };
  win.emit("message", { source: frame.contentWindow, origin: "null", data: {
    type: "lp-bootstrap-ready", nonce: new URL(frame.src).hash.match(/nonce=([^&]+)/)[1], bridge_version: 1,
  } });
  const received = [];
  guestPort.onmessage = event => received.push(event.data);
  for (let i = 0; i < 20 && !received.some(message => message.type === "lp-launch"); i++) await pause();
  const identity = received.find(message => message.type === "lp-launch").identity;
  guestPort.postMessage({ ...identity, request_id: "sparse-1", kind: "invoke",
    payload: { name: "device.open", args: {}, invocation_id: "sparse-1" } });
  for (let i = 0; i < 20 && !received.some(message => message.kind === "result"); i++) await pause();
  assert.equal(calls, 1);
  assert.equal(received.find(message => message.kind === "result")?.payload.value.code, "invalid_outcome");
  handle.dispose();
  guestPort.close();
});

test("openUrl stays in the parent confirmation and is revoked on freeze", async () => {
  const data = fixture();
  data.artifact.client_effects = ["openUrl"];
  const { element, win } = hostDocument();
  const config = options(data);
  config.policy.clientEffects = ["openUrl"];
  config.allowedOpenUrlOrigins = ["https://docs.example"];
  config.environment = { theme: "light", locale: "zh-Hans", reducedMotion: false };
  const handle = mountAegis(element, config);
  let frame;
  for (let i = 0; i < 20; i++) {
    frame = element.children[0].children.find(child => child.tagName === "iframe");
    if (frame) break;
    await pause();
  }
  assert.ok(frame);
  let guestPort;
  frame.sent = (_message, _origin, ports) => { guestPort = ports[0]; };
  win.emit("message", { source: frame.contentWindow, origin: "null", data: {
    type: "lp-bootstrap-ready", nonce: new URL(frame.src).hash.match(/nonce=([^&]+)/)[1], bridge_version: 1,
  } });
  const received = [];
  guestPort.onmessage = event => received.push(event.data);
  for (let i = 0; i < 20 && !received.some(message => message.type === "lp-launch"); i++) await pause();
  const identity = received.find(message => message.type === "lp-launch").identity;
  const send = (kind, payload, request_id) => guestPort.postMessage({ ...identity, request_id, kind, payload });
  send("ready", {}, "ready-1");
  send("client_effect", { name: "openUrl", url: "https://docs.example/guide" }, "effect-before-frame");
  for (let i = 0; i < 20 && !received.some(message => message.request_id === "effect-before-frame"); i++) await pause();
  assert.equal(received.find(message => message.request_id === "effect-before-frame")?.payload.error.code, "effect_rejected");
  send("first_frame", { state_revision: 0 }, "frame-1");
  await pause();
  send("client_effect", { name: "openUrl", url: "https://docs.example/guide" }, "effect-1");
  for (let i = 0; i < 20 && element.children[0].children.length < 2; i++) await pause();
  const bar = element.children[0].children.find(child => child.className === "littlepress-program-confirmation");
  assert.ok(bar);
  assert.equal(bar.children[1].textContent, "打开 https://docs.example/guide？");
  assert.equal(bar.children[3].textContent, "打开链接");
  assert.equal(bar.children[2].textContent, "取消");
  assert.equal(bar.children[3].rel, "noopener noreferrer");
  assert.equal(bar.children[3].referrerPolicy, "no-referrer");
  send("client_effect", { name: "openUrl", url: "https://docs.example/other" }, "effect-pending");
  for (let i = 0; i < 20 && !received.some(message => message.request_id === "effect-pending"); i++) await pause();
  assert.equal(received.find(message => message.request_id === "effect-pending")?.payload.error.code, "effect_pending");
  assert.equal(element.children[0].children.find(child => child.className === "littlepress-program-confirmation"), bar);
  let prevented = false;
  bar.children[3].listeners.get("click")({ isTrusted: false, preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  await pause();
  assert.equal(received.find(message => message.request_id === "effect-1")?.payload.error.code, "effect_cancelled");
  send("client_effect", { name: "openUrl", url: "https://docs.example/guide" }, "effect-2");
  for (let i = 0; i < 20 && !element.children[0].children.some(child => child.className === "littlepress-program-confirmation"); i++) await pause();
  win.emit("freeze");
  await pause();
  assert.equal(received.find(message => message.request_id === "effect-2")?.payload.error.code, "effect_cancelled");
  handle.dispose();
  guestPort.close();
});

test("fixed runner failure codes reach Host status without exposing exception text", async () => {
  for (const code of ["cpu_limit", "program_error", "job_limit", "message_limit", "invalid_program_message", "worker_timeout"]) {
    const app = await launched(fixture(), {}, false);
    app.send("failed", { code }, `failure-${code}`);
    for (let index = 0; index < 30 && app.statuses.at(-1)?.status !== "failed"; index++) await pause();
    assert.deepEqual(app.statuses.at(-1), { status: "failed", code });
    app.handle.dispose();
    app.guestPort.close();
  }
  const app = await launched(fixture(), {}, false);
  app.send("failed", { code: "Error: PRIVATE-DATA" }, "invalid-failure");
  for (let index = 0; index < 30 && app.statuses.at(-1)?.status !== "failed"; index++) await pause();
  assert.deepEqual(app.statuses.at(-1), { status: "failed", code: "invalid_message" });
  app.handle.dispose();
  app.guestPort.close();
});

test("uncooperative authorization rejects on time and never calls the handler", async () => {
  let handles = 0;
  const app = await launched(fixture(), { actions: { "device.open": {
    consequence: "none", decode: args => args,
    authorize: () => new Promise(() => {}),
    handle: async () => { handles++; return { status: "succeeded", value: null }; },
    timeoutMs: 15,
  } } });
  app.send("invoke", { name: "device.open", args: { deviceId: "A" }, invocation_id: "authorization-1" }, "authorize-1");
  const first = await resultFor(app.received, "authorize-1");
  assert.deepEqual(first.payload.value, { status: "rejected", code: "authorization_timeout" });
  assert.equal(handles, 0);
  app.send("invoke", { name: "device.open", args: { deviceId: "A" }, invocation_id: "authorization-1" }, "authorize-repeat");
  assert.deepEqual((await resultFor(app.received, "authorize-repeat")).payload.value, first.payload.value);
  app.send("invoke", { name: "device.open", args: { deviceId: "B" }, invocation_id: "authorization-2" }, "authorize-2");
  assert.deepEqual((await resultFor(app.received, "authorize-2")).payload.value, first.payload.value);
  assert.equal(handles, 0);
  app.handle.dispose();
  app.guestPort.close();
});

test("authorization time reduces the handler's remaining invocation deadline", async () => {
  let authorize;
  let handled = 0;
  const app = await launched(fixture(), { actions: { "device.open": {
    consequence: "none", decode: args => args,
    authorize: () => new Promise(resolve => { authorize = resolve; }),
    handle: () => { handled++; return new Promise(() => {}); },
    timeoutMs: 1000,
  } } });
  const performanceNowDescriptor = Object.getOwnPropertyDescriptor(performance, "now");
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const timers = [];
  let now = 1000;
  Object.defineProperty(performance, "now", { configurable: true, value: () => now });
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay > 0 && delay <= 1000) {
      const timer = { fake: true, callback, delay, cleared: false };
      timers.push(timer);
      return timer;
    }
    return nativeSetTimeout(callback, delay, ...args);
  };
  globalThis.clearTimeout = timer => {
    if (timer?.fake) timer.cleared = true;
    else nativeClearTimeout(timer);
  };
  try {
    app.send("invoke", { name: "device.open", args: {}, invocation_id: "budget-1" }, "budget-1");
    for (let index = 0; index < 30 && !authorize; index++) await pause();
    assert.ok(authorize);
    now += 750;
    authorize(true);
    for (let index = 0; index < 30 && !handled; index++) await pause();
    assert.equal(handled, 1);
    assert.equal(timers[1]?.delay, 250);
    now += 250;
    timers[1].callback();
    assert.deepEqual((await resultFor(app.received, "budget-1")).payload.value,
      { status: "unknown", code: "action_timeout" });
  } finally {
    if (performanceNowDescriptor) Object.defineProperty(performance, "now", performanceNowDescriptor);
    else delete performance.now;
    globalThis.setTimeout = nativeSetTimeout;
    globalThis.clearTimeout = nativeClearTimeout;
    app.handle.dispose();
    app.guestPort.close();
  }
});

test("invocation deadlines ignore wall clock changes before and after the handler starts", async () => {
  const nativeNow = Date.now;
  const performanceNowDescriptor = Object.getOwnPropertyDescriptor(performance, "now");
  for (const wallClockShift of [0, -60_000, 60_000]) {
    for (const stage of ["decode", "authorize", "handle", "handle-error", "within-budget"]) {
      let now = 1000, wallNow = nativeNow(), authorized = 0, handled = 0;
      const advance = () => {
        now += stage === "within-budget" ? 10 : 1000;
        wallNow += (stage === "within-budget" ? 10 : 1000) + wallClockShift;
      };
      const app = await launched(fixture(), { actions: { "device.open": {
        consequence: "none", decode: args => { if (stage === "decode" || stage === "within-budget") advance(); return args; },
        authorize: () => { authorized++; if (stage === "authorize") advance(); return true; },
        handle: async () => {
          handled++;
          if (stage.startsWith("handle")) advance();
          if (stage === "handle-error") throw new Error("Host failed after the deadline");
          return { status: "succeeded", value: null };
        },
        timeoutMs: 1000,
      } } });
      Date.now = () => wallNow;
      Object.defineProperty(performance, "now", { configurable: true, value: () => now });
      try {
        app.send("invoke", { name: "device.open", args: {}, invocation_id: "clock" }, "clock");
        const outcome = (await resultFor(app.received, "clock")).payload.value;
        const label = `${stage}, wall clock shift ${wallClockShift}`;
        assert.deepEqual(outcome, stage === "within-budget" ? { status: "succeeded", value: null }
          : stage.startsWith("handle") ? { status: "unknown", code: "action_timeout" }
          : { status: "rejected", code: "authorization_timeout" }, label);
        assert.equal(authorized, stage === "decode" ? 0 : 1, label);
        assert.equal(handled, stage.startsWith("handle") || stage === "within-budget" ? 1 : 0, label);
        app.send("invoke", { name: "device.open", args: {}, invocation_id: "clock" }, "clock-repeat");
        assert.deepEqual((await resultFor(app.received, "clock-repeat")).payload.value, outcome, label);
        assert.equal(handled, stage.startsWith("handle") || stage === "within-budget" ? 1 : 0, "retry must not repeat a Host action");
      } finally {
        Date.now = nativeNow;
        if (performanceNowDescriptor) Object.defineProperty(performance, "now", performanceNowDescriptor);
        else delete performance.now;
        app.handle.dispose(); app.guestPort.close();
      }
    }
  }
});

test("pending authorization cannot exceed 32 calls and releases capacity after timeout", async () => {
  let handles = 0;
  const app = await launched(fixture(), { actions: { "device.open": {
    consequence: "none", decode: args => args,
    authorize: () => new Promise(() => {}),
    handle: async () => { handles++; return { status: "succeeded", value: null }; },
    timeoutMs: 80,
  } } });
  for (let index = 1; index <= 33; index++) {
    app.send("invoke", { name: "device.open", args: { deviceId: "A" }, invocation_id: `pending-${index}` }, `pending-${index}`);
  }
  assert.deepEqual((await resultFor(app.received, "pending-33")).payload.value,
    { status: "rejected", code: "invocation_limit" });
  assert.deepEqual((await resultFor(app.received, "pending-1")).payload.value,
    { status: "rejected", code: "authorization_timeout" });
  app.send("invoke", { name: "device.open", args: { deviceId: "A" }, invocation_id: "pending-34" }, "pending-34");
  assert.deepEqual((await resultFor(app.received, "pending-34")).payload.value,
    { status: "rejected", code: "authorization_timeout" });
  assert.equal(handles, 0);
  app.handle.dispose();
  app.guestPort.close();
});

test("an uncooperative output releases later selections and cannot poison a retry", async () => {
  const data = fixture();
  let snapshot = { revision: 0, inputs: { selected: "A" } };
  let releaseOld;
  let releaseRetired;
  const commits = [];
  const nativeSetTimeout = globalThis.setTimeout;
  let outputTimers = 0;
  let app;
  try {
    app = await launched(data, { stateBinding: {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      commitOutput: (_name, value, expectedRevision) => {
        commits.push({ value, expectedRevision });
        if (commits.length === 1) return new Promise(resolve => { releaseOld = resolve; });
        if (commits.length === 3) return new Promise(resolve => { releaseRetired = resolve; });
        assert.equal(expectedRevision, snapshot.revision);
        snapshot = { revision: snapshot.revision + 1, inputs: { selected: value } };
        return snapshot;
      },
    } });
    // Queue time reduces the first output timer below the full receipt deadline.
    globalThis.setTimeout = (callback, delay, ...args) =>
      nativeSetTimeout(callback, delay > 1000 && delay <= 29_000 && ++outputTimers === 1 ? 15 : delay, ...args);
    app.send("set_output", { name: "selected", value: "stalled", expected_revision: 0 }, "output-stalled");
    for (let index = 0; index < 30 && commits.length < 1; index++) await pause();
    assert.equal(commits.length, 1);
    app.send("set_output", { name: "selected", value: "B", expected_revision: 0 }, "output-B");
    assert.equal((await resultFor(app.received, "output-stalled")).payload.error.code, "output_timeout");
    assert.deepEqual((await resultFor(app.received, "output-B")).payload.value,
      { revision: 1, inputs: { selected: "B" } });
    assert.equal(commits.length, 2);

    app.send("set_output", { name: "selected", value: "retired", expected_revision: 1 }, "output-retired");
    for (let index = 0; index < 30 && commits.length < 3; index++) await pause();
    assert.equal(commits.length, 3);
    const previousFrame = app.frame;
    const retry = app.handle.retry();
    let nextFrame;
    for (let index = 0; index < 30; index++) {
      nextFrame = app.element.children[0].children.find(child => child.tagName === "iframe");
      if (nextFrame && nextFrame !== previousFrame) break;
      await pause();
    }
    assert.ok(nextFrame && nextFrame !== previousFrame);
    let nextPort;
    nextFrame.sent = (_message, _origin, ports) => { nextPort = ports[0]; };
    app.win.emit("message", { source: nextFrame.contentWindow, origin: "null", data: {
      type: "lp-bootstrap-ready", nonce: new URL(nextFrame.src).hash.match(/nonce=([^&]+)/)[1], bridge_version: 1,
    } });
    const nextReceived = [];
    nextPort.onmessage = event => nextReceived.push(event.data);
    for (let index = 0; index < 30 && !nextReceived.some(message => message.type === "lp-launch"); index++) await pause();
    const identity = nextReceived.find(message => message.type === "lp-launch")?.identity;
    assert.ok(identity);
    const nextSend = (kind, payload, id) => nextPort.postMessage({ ...identity, request_id: id, kind, payload });
    nextSend("ready", {}, "retry-ready");
    nextSend("first_frame", { state_revision: 1 }, "retry-frame");
    await retry;
    nextSend("set_output", { name: "selected", value: "C", expected_revision: 1 }, "output-C");
    assert.deepEqual((await resultFor(nextReceived, "output-C")).payload.value,
      { revision: 2, inputs: { selected: "C" } });

    releaseOld({ revision: 999, inputs: { selected: "old" } });
    releaseRetired({ revision: 1000, inputs: { selected: "retired" } });
    await pause();
    nextSend("set_output", { name: "selected", value: "D", expected_revision: 2 }, "output-D");
    assert.deepEqual((await resultFor(nextReceived, "output-D")).payload.value,
      { revision: 3, inputs: { selected: "D" } });
    assert.equal(commits.length, 5);
    nextPort.close();
  } finally {
    globalThis.setTimeout = nativeSetTimeout;
    app?.handle.dispose();
    app?.guestPort.close();
  }
});

test("openUrl distinguishes trusted activation, expiry, and retry revocation", async () => {
  const data = fixture();
  data.artifact.client_effects = ["openUrl"];
  const config = options(data);
  config.policy.clientEffects = ["openUrl"];
  config.allowedOpenUrlOrigins = ["https://docs.example"];
  const app = await launched(data, config);
  const destination = "https://docs.example/full/path?q=1#section";
  const request = id => app.send("client_effect", { name: "openUrl", url: destination }, id);
  const confirmation = async () => {
    for (let index = 0; index < 30 && !app.element.children[0].children.some(
      child => child.className === "littlepress-program-confirmation"); index++) await pause();
    const bar = app.element.children[0].children.find(child => child.className === "littlepress-program-confirmation");
    assert.ok(bar);
    return bar;
  };

  request("activate");
  const first = await confirmation();
  assert.equal(first.children[1].textContent, `Open ${destination}?`);
  assert.equal(first.children[3].href, destination);
  assert.equal(first.children[3].referrerPolicy, "no-referrer");
  let early = false;
  first.children[3].listeners.get("click")({ isTrusted: true, defaultPrevented: false,
    preventDefault: () => { early = true; } });
  assert.equal(early, true, "a click within the arming delay does not navigate");
  await pause();
  assert.equal(first.removed, undefined, "and the confirmation stays open");
  const nowDescriptor = Object.getOwnPropertyDescriptor(performance, "now");
  const base = performance.now();
  Object.defineProperty(performance, "now", { configurable: true, value: () => base + 600 });
  let prevented = false;
  try {
    first.children[3].listeners.get("click")({ isTrusted: true, defaultPrevented: false,
      preventDefault: () => { prevented = true; } });
  } finally {
    if (nowDescriptor) Object.defineProperty(performance, "now", nowDescriptor); else delete performance.now;
  }
  assert.equal(prevented, false);
  assert.deepEqual((await resultFor(app.received, "activate")).payload,
    { ok: true, value: { status: "link_activated" } });

  request("expire");
  const expiring = await confirmation();
  const originalNow = Date.now;
  const now = originalNow();
  let expiredPrevented = false;
  try {
    Date.now = () => now + 25_001;
    expiring.children[3].listeners.get("click")({ isTrusted: true, defaultPrevented: false,
      preventDefault: () => { expiredPrevented = true; } });
  } finally { Date.now = originalNow; }
  assert.equal(expiredPrevented, true);
  assert.equal((await resultFor(app.received, "expire")).payload.error.code, "effect_expired");

  request("revoke");
  const revoking = await confirmation();
  void app.handle.retry();
  await pause();
  assert.equal(revoking.removed, true);
  let revokedPrevented = false;
  revoking.children[3].listeners.get("click")({ isTrusted: true, defaultPrevented: false,
    preventDefault: () => { revokedPrevented = true; } });
  assert.equal(revokedPrevented, true);
  app.handle.dispose();
  app.guestPort.close();
});

test("long link confirmation and fallback keep full text and usable local controls", async () => {
  const data = fixture();
  data.artifact.client_effects = ["openUrl"];
  const config = options(data);
  config.policy.clientEffects = ["openUrl"];
  config.allowedOpenUrlOrigins = ["https://docs.example"];
  const app = await launched(data, config);
  try {
    const url = `https://docs.example/${"a".repeat(2048)}`;
    app.send("client_effect", { name: "openUrl", url }, "long-link");
    for (let index = 0; index < 30 && app.element.children[0].children.length < 2; index++) await pause();
    const root = app.element.children[0];
    const bar = root.children.find(child => child.className === "littlepress-program-confirmation");
    assert.ok(bar);
    assert.equal(bar.children[0].textContent, "Your confirmation is needed");
    assert.equal(bar.children[1].textContent, `Open ${url}?`);
    assert.equal(bar.children[1].style.overflowWrap, "anywhere");
    assert.equal(bar.style.flexWrap, "wrap");
    assert.equal(bar.style.borderRadius, "8px", "the SDK's panel is set apart from the program");
    for (const control of bar.children.slice(2)) {
      assert.equal(control.style.minHeight, "44px");
      assert.equal(control.style.minWidth, "44px");
      assert.equal(control.style.outline, undefined);
    }
    const [cancel, link] = bar.children.slice(2);
    assert.equal(cancel.style.color, "inherit");
    assert.equal(link.style.fontWeight, "600", "Open link is the primary control");
    link.listeners.get("focus")();
    assert.equal(link.style.outline, "2px solid #18181b");
    link.listeners.get("blur")();
    assert.equal(link.style.outline, "");
    assert.equal(app.element.style.overflowWrap, undefined);
  } finally {
    app.handle.dispose();
    app.guestPort.close();
  }

  const fallbackText = `Unavailable: ${"x".repeat(2048)}`;
  const { element } = hostDocument();
  const fallback = options(fixture());
  fallback.policy.enabled = false;
  fallback.policy.fallbackText = fallbackText;
  const handle = mountAegis(element, fallback);
  for (let index = 0; index < 30 && element.children[0].children[0]?.textContent !== fallbackText; index++) await pause();
  assert.equal(element.children[0].children[0].textContent, fallbackText);
  assert.equal(element.children[0].children[0].style.overflowWrap, "anywhere");
  handle.dispose();
});

for (const wallClockShift of [0, -60_000, 60_000]) test(`queued outputs expire from receipt despite wall clock shift ${wallClockShift}`, async () => {
  const commits = [];
  let snapshot = { revision: 0, inputs: { selected: "A" } };
  let releaseOld;
  const app = await launched(fixture(), { stateBinding: {
    getSnapshot: () => snapshot, subscribe: () => () => {},
    commitOutput: (_name, value) => {
      commits.push(value);
      if (value === "B") return new Promise(resolve => { releaseOld = resolve; });
      snapshot = { revision: snapshot.revision + 1, inputs: { selected: value } };
      return snapshot;
    },
  } });
  const nativeNow = Date.now;
  const performanceNowDescriptor = Object.getOwnPropertyDescriptor(performance, "now");
  const nativeSetTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  const timers = new Set();
  let now = performance.now();
  let wallNow = nativeNow();
  Date.now = () => wallNow;
  Object.defineProperty(performance, "now", { configurable: true, value: () => now });
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay > 1000 && delay <= 29_000) {
      const timer = { callback: () => callback(...args), due: now + delay };
      timers.add(timer);
      return timer;
    }
    return nativeSetTimeout(callback, delay, ...args);
  };
  globalThis.clearTimeout = timer => {
    if (!timers.delete(timer)) nativeClearTimeout(timer);
  };
  try {
    for (const value of ["B", "C", "D"]) app.send("set_output", { name: "selected", value, expected_revision: 0 }, `deadline-${value}`);
    for (let index = 0; index < 30 && commits.length < 1; index++) await pause();
    assert.deepEqual(commits, ["B"]);
    now += 29_000;
    wallNow += 29_000 + wallClockShift;
    for (const timer of [...timers]) if (timer.due <= now && timers.delete(timer)) timer.callback();
    for (let index = 0; index < 10; index++) await pause();
    assert.deepEqual(commits, ["B"], "expired queued proposals must never reach the Host");
    for (const value of ["B", "C", "D"]) assert.equal((await resultFor(app.received, `deadline-${value}`)).payload.error.code, "output_timeout");
    assert.deepEqual(snapshot, { revision: 0, inputs: { selected: "A" } });
    app.send("set_output", { name: "selected", value: "E", expected_revision: 0 }, "recovered");
    assert.equal((await resultFor(app.received, "recovered")).payload.value.revision, 1);
    releaseOld({ revision: 999, inputs: { selected: "old" } });
    await pause();
    app.send("set_output", { name: "selected", value: "F", expected_revision: 1 }, "after-late");
    assert.equal((await resultFor(app.received, "after-late")).payload.value.revision, 2);
    assert.deepEqual(commits, ["B", "E", "F"]);
  } finally {
    app.handle.dispose(); app.guestPort.close();
    Date.now = nativeNow;
    if (performanceNowDescriptor) Object.defineProperty(performance, "now", performanceNowDescriptor);
    else delete performance.now;
    globalThis.setTimeout = nativeSetTimeout;
    globalThis.clearTimeout = nativeClearTimeout;
  }
});

test("output proposals cannot accumulate beyond the existing pending limit", async () => {
  let commits = 0;
  const app = await launched(fixture(), { stateBinding: {
    getSnapshot: () => ({ revision: 0, inputs: { selected: "A" } }), subscribe: () => () => {},
    commitOutput: () => { commits++; return new Promise(() => {}); },
  } });
  try {
    for (let index = 0; index < 33; index++) app.send("set_output", { name: "selected", value: "B", expected_revision: 0 }, `capacity-${index}`);
    const result = await resultFor(app.received, "capacity-32");
    assert.equal(result.payload.ok, false);
    assert.equal(result.payload.error.code, "output_capacity");
    assert.equal(commits, 1);
  } finally { app.handle.dispose(); app.guestPort.close(); }
});

// --- Out-of-frame confirmation of consequential actions (docs/architecture/surface-pipeline.md)


function confirmRegistration(changes = {}) {
  const calls = { authorize: 0, handle: 0, describe: 0 };
  const registration = {
    consequence: "confirm",
    decode: args => ({ deviceId: args.deviceId, name: `Device ${args.deviceId}` }),
    authorize: () => { calls.authorize++; return true; },
    describe: decoded => {
      calls.describe++;
      return { title: "Unlock the door", fields: [{ arg: "deviceId", label: "Device", value: decoded.name }] };
    },
    handle: async decoded => { calls.handle++; calls.handled = decoded; return { status: "succeeded", value: { unlocked: true } }; },
    timeoutMs: 1000,
    ...changes,
  };
  return { registration, calls };
}

async function confirmBar(app, present = true) {
  const find = () => app.element.children[0].children.find(child => child.className === "littlepress-program-confirmation");
  if (present) await eventually(() => !!find()); else for (let index = 0; index < 30 && find(); index++) await pause();
  const bar = find();
  if (present) assert.ok(bar, "confirmation bar should be shown"); else assert.equal(bar, undefined);
  return bar;
}
async function relaunch(app) {
  const previousFrame = app.element.children[0].children.find(child => child.tagName === "iframe");
  const retry = app.handle.retry();
  let frame;
  await eventually(() => {
    frame = app.element.children[0].children.find(child => child.tagName === "iframe");
    return frame && frame !== previousFrame;
  });
  assert.ok(frame && frame !== previousFrame);
  let port;
  frame.sent = (_message, _origin, ports) => { port = ports[0]; };
  app.win.emit("message", { source: frame.contentWindow, origin: "null", data: {
    type: "lp-bootstrap-ready", nonce: new URL(frame.src).hash.match(/nonce=([^&]+)/)[1], bridge_version: 1,
  } });
  const received = [];
  port.onmessage = event => received.push(event.data);
  await eventually(() => received.some(message => message.type === "lp-launch"));
  const identity = received.find(message => message.type === "lp-launch")?.identity;
  assert.ok(identity);
  const send = (kind, payload, id) => port.postMessage({ ...identity, request_id: id, kind, payload });
  send("ready", {}, "retry-ready");
  send("first_frame", { state_revision: 0 }, "retry-frame");
  await retry;
  return { send, received };
}
const buttonsOf = bar => { const row = bar.children.at(-1); return { cancel: row.children[0], accept: row.children[1] }; };
const texts = node => [node.textContent, ...(node.children ?? []).flatMap(texts)].filter(Boolean);
const invokeDevice = (app, request, invocation, args = { deviceId: "A" }) =>
  app.send("invoke", { name: "device.open", args, invocation_id: invocation }, request);

test("a registration without a consequence, or confirm without describe, stops before any read", async () => {
  for (const broken of [
    { decode: args => args, authorize: () => true, handle: async () => ({ status: "cancelled" }), timeoutMs: 1000 },
    { consequence: "confirm", decode: args => args, authorize: () => true, handle: async () => ({ status: "cancelled" }), timeoutMs: 1000 },
    { consequence: "maybe", decode: args => args, authorize: () => true, handle: async () => ({ status: "cancelled" }), timeoutMs: 1000 },
    { registration: { consequence: "none", decode: args => args, authorize: () => true, handle: async () => ({ status: "cancelled" }), timeoutMs: 1000 },
      confirmAction: "not a function" },
  ]) {
    const data = fixture();
    const { element } = hostDocument();
    const statuses = [];
    let reads = 0;
    mountAegis(element, options(data, {
      actions: { "device.open": broken.registration ?? broken },
      ...(broken.confirmAction ? { confirmAction: broken.confirmAction } : {}),
      readSource: async () => { reads++; return data.source; },
      readRuntimeAsset: async () => { reads++; return new Uint8Array(); },
      onStatus: status => statuses.push(status),
    }));
    for (let index = 0; index < 10; index++) await pause();
    assert.equal(reads, 0);
    assert.equal(element.children[0].children.some(child => child.tagName === "iframe"), false);
    assert.deepEqual(statuses.at(-1), { status: "failed", code: "invalid_registration" });
  }
});

test("a consequential action waits for a real, armed click outside the frame and runs once", async () => {
  const clock = withClock();
  const data = fixture();
  const { registration, calls } = confirmRegistration();
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    invokeDevice(app, "call-1", "inv-1");
    const bar = await confirmBar(app);
    assert.equal(calls.handle, 0, "nothing runs before the user decides");
    assert.equal(calls.authorize, 1);
    assert.deepEqual(texts(bar).slice(0, 3), ["Your confirmation is needed", "Unlock the door", "Device: Device A"]);
    assert.equal(buttonsOf(bar).accept.style.fontWeight, "600", "Confirm is the primary control");
    assert.equal(app.doc.activeElement, bar, "focus goes to the bar, not to Confirm");
    const { accept } = buttonsOf(bar);
    accept.listeners.get("click")({ isTrusted: true });   // before the 500 ms arming delay
    for (let index = 0; index < 5; index++) await pause();
    assert.equal(calls.handle, 0);
    await clock.advance(600);
    accept.listeners.get("click")({ isTrusted: false });  // synthetic, after arming
    for (let index = 0; index < 5; index++) await pause();
    assert.equal(calls.handle, 0, "a synthetic click never confirms");
    await confirmBar(app);
    accept.listeners.get("click")({ isTrusted: true });
    const result = await resultFor(app.received, "call-1");
    assert.deepEqual(result.payload.value, { status: "succeeded", value: { unlocked: true } });
    assert.equal(calls.handle, 1);
    assert.deepEqual(calls.handled, { deviceId: "A", name: "Device A" }, "handle gets the value that was shown");
    assert.equal(calls.authorize, 2, "authorized again after the user confirmed");
    await confirmBar(app, false);
    // The same invocation id is answered from the recorded result: no second prompt, no second run.
    invokeDevice(app, "call-1-again", "inv-1");
    assert.deepEqual((await resultFor(app.received, "call-1-again")).payload.value, result.payload.value);
    await confirmBar(app, false);
    assert.equal(calls.handle, 1);
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

test("cancel is cancelled, expiry is rejected, and three refusals in a row block prompts until retry", async () => {
  const clock = withClock();
  const data = fixture();
  const { registration, calls } = confirmRegistration();
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    invokeDevice(app, "c1", "inv-c1");
    buttonsOf(await confirmBar(app)).cancel.listeners.get("click")({ isTrusted: true });
    assert.deepEqual((await resultFor(app.received, "c1")).payload.value, { status: "cancelled" });
    invokeDevice(app, "c2", "inv-c2");
    await confirmBar(app);
    await clock.advance(25_001);
    assert.deepEqual((await resultFor(app.received, "c2")).payload.value, { status: "rejected", code: "confirmation_expired" });
    invokeDevice(app, "c3", "inv-c3");
    buttonsOf(await confirmBar(app)).cancel.listeners.get("click")({ isTrusted: true });
    await resultFor(app.received, "c3");
    invokeDevice(app, "c4", "inv-c4");
    assert.deepEqual((await resultFor(app.received, "c4")).payload.value, { status: "rejected", code: "confirmation_blocked" });
    await confirmBar(app, false);
    assert.equal(calls.handle, 0);
    // Retry starts a new execution attempt, and the user can be asked again.
    const next = await relaunch(app);
    next.send("invoke", { name: "device.open", args: { deviceId: "A" }, invocation_id: "inv-c5" }, "c5");
    await confirmBar(app);
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

test("a description that misses, invents or overruns an argument is refused before any prompt", async () => {
  const cases = [
    [{ describe: () => ({ title: "Send", fields: [] }) }, { deviceId: "A" }, "confirmation_incomplete"],
    [{ describe: () => ({ title: "Send", fields: [{ arg: "deviceId", label: "Device", value: "A" }, { arg: "ghost", label: "Ghost", value: "?" }] }) },
      { deviceId: "A" }, "confirmation_incomplete"],
    [{ describe: () => ({ title: "Send", fields: [{ arg: "deviceId", label: "Device", value: "A" }], notShown: [{ arg: "deviceId", reason: "x" }] }) },
      { deviceId: "A" }, "confirmation_incomplete"],
    [{ describe: () => ({ title: "Send", fields: [{ arg: "deviceId", label: "Device", value: "x".repeat(2001) }] }) },
      { deviceId: "A" }, "confirmation_too_long"],
    [{ describe: () => { throw new Error("host bug"); } }, { deviceId: "A" }, "confirmation_incomplete"],
    [{}, ["A"], "invalid_args"],
  ];
  for (const [changes, args, code] of cases) {
    const data = fixture();
    const { registration, calls } = confirmRegistration({ decode: value => value, ...changes });
    const app = await launched(data, { actions: { "device.open": registration } });
    invokeDevice(app, "bad", "inv-bad", args);
    assert.deepEqual((await resultFor(app.received, "bad")).payload.value, { status: "rejected", code });
    await confirmBar(app, false);
    assert.equal(calls.handle, 0);
    app.handle.dispose(); app.guestPort.close();
  }
});

test("one confirmation at a time; pausing or hiding the page revokes it without counting as a refusal", async () => {
  const data = fixture();
  const { registration, calls } = confirmRegistration();
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    for (let round = 0; round < 4; round++) {
      invokeDevice(app, `first-${round}`, `inv-first-${round}`);
      await confirmBar(app);
      invokeDevice(app, `second-${round}`, `inv-second-${round}`, { deviceId: "B" });
      assert.deepEqual((await resultFor(app.received, `second-${round}`)).payload.value,
        { status: "rejected", code: "confirmation_pending" });
      // Alternate an explicit pause with the page being hidden.
      if (round % 2) { app.doc.visibilityState = "hidden"; app.doc.emit("visibilitychange"); }
      else app.handle.pause();
      assert.deepEqual((await resultFor(app.received, `first-${round}`)).payload.value,
        { status: "rejected", code: "confirmation_revoked" });
      await confirmBar(app, false);
      if (round % 2) { app.doc.visibilityState = "visible"; app.doc.emit("visibilitychange"); }
      else app.handle.resume();
    }
    // Four revocations later the attempt is still not blocked.
    invokeDevice(app, "after", "inv-after");
    await confirmBar(app);
    assert.equal(calls.handle, 0);
  } finally { app.handle.dispose(); app.guestPort.close(); }
});

test("after the user confirms, a refused second authorization does not run the action", async () => {
  const clock = withClock();
  const data = fixture();
  let allow = true;
  const { registration, calls } = confirmRegistration({ authorize: () => { const value = allow; allow = false; return value; } });
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    invokeDevice(app, "stale", "inv-stale");
    const bar = await confirmBar(app);
    await clock.advance(600);
    buttonsOf(bar).accept.listeners.get("click")({ isTrusted: true });
    assert.deepEqual((await resultFor(app.received, "stale")).payload.value, { status: "rejected", code: "not_authorized" });
    assert.equal(calls.handle, 0);
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

test("the time the user takes to decide does not use up the action's budget", async () => {
  const clock = withClock();
  const data = fixture();
  const { registration, calls } = confirmRegistration({ timeoutMs: 1000 });
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    invokeDevice(app, "slow", "inv-slow");
    const bar = await confirmBar(app);
    await clock.advance(20_000);
    buttonsOf(bar).accept.listeners.get("click")({ isTrusted: true });
    assert.deepEqual((await resultFor(app.received, "slow")).payload.value, { status: "succeeded", value: { unlocked: true } });
    assert.equal(calls.handle, 1);
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

test("program text is shown separately as program content and as plain text", async () => {
  const data = fixture();
  const { registration } = confirmRegistration({
    decode: value => value,
    describe: decoded => ({
      title: "Send a message", fields: [{ arg: "deviceId", label: "To", value: "Front desk" }],
      programText: [{ arg: "body", label: "Message", text: decoded.body }],
    }),
  });
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    invokeDevice(app, "msg", "inv-msg", { deviceId: "A", body: "<b>Free</b> today" });
    const bar = await confirmBar(app);
    const quoted = bar.children.find(child => child.children?.some(line => line.textContent === "From the program"));
    assert.ok(quoted, "program text sits in its own quoted block");
    assert.ok(texts(quoted).includes("<b>Free</b> today"), "shown as text, not markup");
    assert.equal(texts(bar).filter(text => text.includes("Free")).length, 1, "only inside the quoted block");
  } finally { app.handle.dispose(); app.guestPort.close(); }
});

test("retry while a confirmation is shown removes it and records the call as interrupted", async () => {
  const data = fixture();
  const { registration, calls } = confirmRegistration();
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    invokeDevice(app, "before-retry", "inv-retry");
    await confirmBar(app);
    const next = await relaunch(app);
    await confirmBar(app, false);
    next.send("invoke", { name: "device.open", args: { deviceId: "A" }, invocation_id: "inv-retry" }, "after-retry");
    assert.deepEqual((await resultFor(next.received, "after-retry")).payload.value, { status: "rejected", code: "interrupted" });
    await confirmBar(app, false);
    assert.equal(calls.handle, 0);
  } finally { app.handle.dispose(); app.guestPort.close(); }
});

test("an argument may be shown on several lines, but never both shown and not shown", async () => {
  const data = fixture();
  const { registration } = confirmRegistration({
    decode: value => value,
    describe: () => ({ title: "Pay", fields: [
      { arg: "deviceId", label: "Amount", value: "12.00" }, { arg: "deviceId", label: "Currency", value: "SGD" },
    ] }),
  });
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    invokeDevice(app, "split", "inv-split");
    const bar = await confirmBar(app);
    assert.deepEqual(texts(bar).slice(1, 4), ["Pay", "Amount: 12.00", "Currency: SGD"]);
  } finally { app.handle.dispose(); app.guestPort.close(); }
});

test("time spent in describe uses the action budget; only the shown bar pauses it", async () => {
  const clock = withClock();
  const data = fixture();
  const { registration, calls } = confirmRegistration({
    timeoutMs: 1000,
    describe: decoded => {
      clock.now += 1200; // a slow Host lookup
      return { title: "Unlock the door", fields: [{ arg: "deviceId", label: "Device", value: decoded.name }] };
    },
  });
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    invokeDevice(app, "slow-describe", "inv-slow-describe");
    assert.deepEqual((await resultFor(app.received, "slow-describe")).payload.value,
      { status: "rejected", code: "authorization_timeout" });
    await confirmBar(app, false);
    assert.equal(calls.handle, 0);
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

test("closing the confirmation returns keyboard focus to the program, unless the user moved it", async () => {
  const clock = withClock();
  const data = fixture();
  const { registration } = confirmRegistration();
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    // Enter on a program button: focus is in the frame when the program asks.
    app.frame.focus();
    invokeDevice(app, "kb-cancel", "inv-kb-cancel");
    let bar = await confirmBar(app);
    assert.equal(app.doc.activeElement, bar);
    buttonsOf(bar).cancel.focus();
    buttonsOf(bar).cancel.listeners.get("click")({ isTrusted: true });
    await resultFor(app.received, "kb-cancel");
    assert.equal(app.doc.activeElement, app.frame, "Tab continues from the program after Cancel");

    invokeDevice(app, "kb-confirm", "inv-kb-confirm");
    bar = await confirmBar(app);
    await clock.advance(600);
    buttonsOf(bar).accept.focus();
    buttonsOf(bar).accept.listeners.get("click")({ isTrusted: true });
    await resultFor(app.received, "kb-confirm");
    assert.equal(app.doc.activeElement, app.frame, "and after Confirm");

    // The user tabbed out to a Host control: closing the bar leaves focus there.
    const hostControl = new app.frame.constructor("button", app.doc);
    app.element.append(hostControl);
    invokeDevice(app, "kb-away", "inv-kb-away");
    bar = await confirmBar(app);
    hostControl.focus();
    buttonsOf(bar).cancel.listeners.get("click")({ isTrusted: true });
    await resultFor(app.received, "kb-away");
    assert.equal(app.doc.activeElement, hostControl);

    // Pausing revokes it without pulling focus into the paused frame.
    app.frame.focus();
    invokeDevice(app, "kb-pause", "inv-kb-pause");
    bar = await confirmBar(app);
    app.handle.pause();
    await resultFor(app.received, "kb-pause");
    assert.equal(app.doc.activeElement, bar, "focus is not moved while paused");
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

// --- A Host that draws its own confirmation (optional confirmAction)

function hostAsker() {
  const asked = [];
  const confirmAction = (request, { signal }) => new Promise((resolve, reject) => {
    const entry = { request, signal, resolve, reject, aborted: false };
    signal.addEventListener("abort", () => { entry.aborted = true; });
    asked.push(entry);
  });
  return { asked, confirmAction };
}
async function asked(list, count = 1) {
  await eventually(() => list.length >= count);
  assert.equal(list.length, count);
  return list[count - 1];
}

test("a Host confirmation replaces the SDK panel and runs the action only after true", async () => {
  const data = fixture();
  const host = hostAsker();
  const { registration, calls } = confirmRegistration({
    decode: value => ({ ...value, name: `Device ${value.deviceId}` }),
    describe: decoded => ({ title: "Send", fields: [{ arg: "deviceId", label: "Device", value: decoded.name }],
      programText: [{ arg: "note", label: "Message", text: decoded.note }] }),
  });
  const app = await launched(data, { actions: { "device.open": registration }, confirmAction: host.confirmAction });
  try {
    invokeDevice(app, "host-yes", "inv-host-yes", { deviceId: "A", note: "<b>hi</b>" });
    const ask = await asked(host.asked);
    await confirmBar(app, false); // the SDK draws nothing
    assert.deepEqual(ask.request, { action: "device.open", title: "Send",
      fields: [{ label: "Device", value: "Device A" }], programText: [{ label: "Message", text: "<b>hi</b>" }] });
    assert.ok(Object.isFrozen(ask.request) && Object.isFrozen(ask.request.fields[0]));
    assert.equal(calls.handle, 0);
    ask.resolve(true);
    assert.deepEqual((await resultFor(app.received, "host-yes")).payload.value, { status: "succeeded", value: { unlocked: true } });
    assert.equal(calls.handle, 1);
    assert.equal(calls.authorize, 2, "authorized again after the Host confirmed");
    assert.equal(ask.aborted, false, "an answered request is not aborted");
  } finally { app.handle.dispose(); app.guestPort.close(); }
});

test("a Host false is a cancel; a Host failure refuses without counting", async () => {
  const data = fixture();
  const host = hostAsker();
  const { registration, calls } = confirmRegistration();
  const app = await launched(data, { actions: { "device.open": registration }, confirmAction: host.confirmAction });
  try {
    for (let round = 0; round < 4; round++) {
      invokeDevice(app, `fail-${round}`, `inv-fail-${round}`);
      (await asked(host.asked, round + 1)).reject(new Error("host dialog broke"));
      assert.deepEqual((await resultFor(app.received, `fail-${round}`)).payload.value,
        { status: "rejected", code: "confirmation_failed" });
    }
    invokeDevice(app, "no", "inv-no");
    (await asked(host.asked, 5)).resolve(false);
    assert.deepEqual((await resultFor(app.received, "no")).payload.value, { status: "cancelled" });
    invokeDevice(app, "odd", "inv-odd");
    (await asked(host.asked, 6)).resolve("yes");
    assert.deepEqual((await resultFor(app.received, "odd")).payload.value, { status: "rejected", code: "confirmation_failed" });
    assert.equal(calls.handle, 0);
  } finally { app.handle.dispose(); app.guestPort.close(); }
});

test("the SDK still expires, revokes and limits a Host confirmation, and tells the Host", async () => {
  const clock = withClock();
  const data = fixture();
  const host = hostAsker();
  const { registration, calls } = confirmRegistration();
  const app = await launched(data, { actions: { "device.open": registration }, confirmAction: host.confirmAction });
  try {
    invokeDevice(app, "one", "inv-one");
    const first = await asked(host.asked);
    invokeDevice(app, "two", "inv-two");
    assert.deepEqual((await resultFor(app.received, "two")).payload.value, { status: "rejected", code: "confirmation_pending" });
    await clock.advance(25_001);
    assert.deepEqual((await resultFor(app.received, "one")).payload.value, { status: "rejected", code: "confirmation_expired" });
    assert.equal(first.aborted, true, "the Host is told to close its UI");
    first.resolve(true); // too late
    invokeDevice(app, "paused", "inv-paused");
    const second = await asked(host.asked, 2);
    app.handle.pause();
    assert.deepEqual((await resultFor(app.received, "paused")).payload.value, { status: "rejected", code: "confirmation_revoked" });
    assert.equal(second.aborted, true);
    app.handle.resume();
    for (const [index, id] of ["n1", "n2"].entries()) {
      invokeDevice(app, id, `inv-${id}`);
      (await asked(host.asked, 3 + index)).resolve(false);
      await resultFor(app.received, id);
    }
    invokeDevice(app, "blocked", "inv-blocked");
    assert.deepEqual((await resultFor(app.received, "blocked")).payload.value, { status: "rejected", code: "confirmation_blocked" });
    assert.equal(calls.handle, 0);
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

test("time the Host's dialog is open does not use the action budget", async () => {
  const clock = withClock();
  const data = fixture();
  const host = hostAsker();
  const { registration, calls } = confirmRegistration({ timeoutMs: 1000 });
  const app = await launched(data, { actions: { "device.open": registration }, confirmAction: host.confirmAction });
  try {
    invokeDevice(app, "slow-host", "inv-slow-host");
    const ask = await asked(host.asked);
    await clock.advance(20_000);
    ask.resolve(true);
    assert.deepEqual((await resultFor(app.received, "slow-host")).payload.value, { status: "succeeded", value: { unlocked: true } });
    assert.equal(calls.handle, 1);
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

test("a confirmation that arrives after 25 s expires even if the timer has not run", async () => {
  const clock = withClock();
  const data = fixture();
  const { registration, calls } = confirmRegistration();
  const app = await launched(data, { actions: { "device.open": registration } });
  try {
    invokeDevice(app, "late-click", "inv-late-click");
    const bar = await confirmBar(app);
    clock.now += 25_001; // time passed, the expiry timer is still queued
    buttonsOf(bar).accept.listeners.get("click")({ isTrusted: true });
    assert.deepEqual((await resultFor(app.received, "late-click")).payload.value, { status: "rejected", code: "confirmation_expired" });
    assert.equal(calls.handle, 0);
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
  const clock2 = withClock();
  const host = hostAsker();
  const second = confirmRegistration();
  const hosted = await launched(fixture(), { actions: { "device.open": second.registration }, confirmAction: host.confirmAction });
  try {
    invokeDevice(hosted, "late-host", "inv-late-host");
    const ask = await asked(host.asked);
    clock2.now += 25_001;
    ask.resolve(true);
    assert.deepEqual((await resultFor(hosted.received, "late-host")).payload.value, { status: "rejected", code: "confirmation_expired" });
    assert.equal(ask.aborted, true);
    assert.equal(second.calls.handle, 0);
  } finally { hosted.handle.dispose(); hosted.guestPort.close(); clock2.restore(); }
});

function linkOptions(data, registration) {
  data.artifact.client_effects = ["openUrl"];
  const config = options(data, { actions: { "device.open": registration }, allowedOpenUrlOrigins: ["https://docs.example"] });
  config.policy.clientEffects = ["openUrl"];
  return config;
}

test("while a confirmation is open the program cannot change its height; the last request applies afterwards", async () => {
  const clock = withClock();
  const data = uiFixture();
  const { registration, calls } = confirmRegistration();
  const app = await launched(data, linkOptions(data, registration));
  try {
    app.send("content_size", { width: 390, height: 700 }, "size-1");
    await eventually(() => app.frame.style.height === "700px");
    assert.equal(app.frame.style.height, "700px");

    invokeDevice(app, "call-1", "inv-1");
    const bar = await confirmBar(app);
    // A program that shrinks itself here would slide Confirm up under a pointer that keeps clicking.
    app.send("content_size", { width: 390, height: 513 }, "size-2");
    app.send("content_size", { width: 390, height: 520 }, "size-3");
    for (let index = 0; index < 10; index++) await pause();
    assert.equal(app.frame.style.height, "700px", "the program area keeps its height while the bar is open");
    buttonsOf(bar).cancel.listeners.get("click")({ isTrusted: true });
    assert.deepEqual((await resultFor(app.received, "call-1")).payload.value, { status: "cancelled" });
    assert.equal(app.frame.style.height, "520px", "the latest request applies once the bar closes");
    assert.equal(calls.handle, 0);

    // The link confirmation holds the height the same way.
    app.send("client_effect", { name: "openUrl", url: "https://docs.example/a" }, "link-1");
    const link = await confirmBar(app);
    app.send("content_size", { width: 390, height: 300 }, "size-4");
    for (let index = 0; index < 10; index++) await pause();
    assert.equal(app.frame.style.height, "520px");
    link.children[2].listeners.get("click")({ isTrusted: true });
    await resultFor(app.received, "link-1");
    assert.equal(app.frame.style.height, "300px");
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

test("Confirm and the link wait 500 ms again whenever they move on screen", async () => {
  const clock = withClock();
  const data = fixture();
  const { registration, calls } = confirmRegistration();
  const app = await launched(data, linkOptions(data, registration));
  try {
    invokeDevice(app, "call-1", "inv-1");
    const { accept } = buttonsOf(await confirmBar(app));
    await clock.advance(600);
    accept.place = { top: 120 };   // the bar moved after it was armed
    accept.listeners.get("click")({ isTrusted: true });
    for (let index = 0; index < 5; index++) await pause();
    assert.equal(calls.handle, 0, "a click right after a move does not confirm");
    await clock.advance(300);
    accept.listeners.get("click")({ isTrusted: true });
    for (let index = 0; index < 5; index++) await pause();
    assert.equal(calls.handle, 0, "still within 500 ms of the move");
    await clock.advance(300);
    accept.listeners.get("click")({ isTrusted: true });
    assert.deepEqual((await resultFor(app.received, "call-1")).payload.value, { status: "succeeded", value: { unlocked: true } });
    assert.equal(calls.handle, 1);

    app.send("client_effect", { name: "openUrl", url: "https://docs.example/a" }, "link-1");
    const link = (await confirmBar(app)).children[3];
    await clock.advance(600);
    link.place = { top: 40 };
    let prevented = false;
    link.listeners.get("click")({ isTrusted: true, defaultPrevented: false, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true, "the moved link does not open");
    await clock.advance(600);
    prevented = false;
    link.listeners.get("click")({ isTrusted: true, defaultPrevented: false, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, false);
    assert.deepEqual((await resultFor(app.received, "link-1")).payload, { ok: true, value: { status: "link_activated" } });
  } finally { app.handle.dispose(); app.guestPort.close(); clock.restore(); }
});

test("a module read that hangs, or fails when aborted, ends as asset_timeout; a cancel ends as cancelled", async (t) => {
  const source = bytes("export const scene = 1;");
  const artifact = { runtime: { id: "aegis-quickjs-ui", version: "2.0.0" } };
  const assets = { modules: new Map([["scene3d.js", { asset_key: "scene3d.js", size_bytes: source.byteLength, sha256: hash(source) }]]) };
  const idle = new AbortController().signal;
  assert.equal(await readRuntimeModule({ readRuntimeAsset: async () => source }, artifact, assets, "scene3d.js", idle), "export const scene = 1;");

  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  // A reader that never answers and ignores its signal.
  const hanging = readRuntimeModule({ readRuntimeAsset: () => new Promise(() => {}) }, artifact, assets, "scene3d.js", idle);
  // A reader that behaves like fetch: it rejects with its own error once its signal is aborted.
  let aborted = 0;
  const fetching = readRuntimeModule({ readRuntimeAsset: (_runtime, _key, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => { aborted++; reject(new DOMException("aborted", "AbortError")); });
  }) }, artifact, assets, "scene3d.js", idle);
  t.mock.timers.tick(10_000);
  await assert.rejects(hanging, { code: "asset_timeout" });
  await assert.rejects(fetching, { code: "asset_timeout" });
  assert.equal(aborted, 1);

  const cancel = new AbortController();
  const cancelled = readRuntimeModule({ readRuntimeAsset: () => new Promise(() => {}) }, artifact, assets, "scene3d.js", cancel.signal);
  cancel.abort();
  await assert.rejects(cancelled, { code: "cancelled" });
  let reads = 0;
  await assert.rejects(readRuntimeModule({ readRuntimeAsset: async () => { reads++; return source; } }, artifact, assets, "scene3d.js", cancel.signal), { code: "cancelled" });
  assert.equal(reads, 0);
});

test("auto-height UI runtime avoids 480px initial minHeight and retains latest pre-first-frame content_size", async () => {
  const data = uiFixture();
  const { doc, win, element } = hostDocument();
  const heights = [];
  const statuses = [];
  const handle = mountAegis(element, options(data, {
    onContentSize: size => heights.push(size.height),
    onStatus: value => statuses.push(value.status),
  }));
  let frame;
  for (let i = 0; i < 30; i++) {
    frame = element.children[0].children.find(child => child.tagName === "iframe");
    if (frame) break;
    await pause();
  }
  assert.ok(frame, "iframe mounted");
  assert.equal(frame.style.minHeight, "0");
  assert.equal(element.children[0].style.minHeight, "0");

  // Complete bootstrap handshake manually without sending first_frame yet.
  const nonceSource = frame.src || frame.srcdoc || "";
  const nonce = /nonce=([^&"]+)/.exec(nonceSource)[1];
  let hostPort;
  frame.contentWindow.postMessage = (message, _origin, transfer) => {
    if (message.type === "lp-connect") hostPort = transfer[0];
  };
  win.emit("message", {
    source: frame.contentWindow,
    origin: "null",
    data: { type: "lp-bootstrap-ready", nonce, bridge_version: 1 },
  });
  await eventually(() => Boolean(hostPort));
  const launch = await new Promise((resolve) => {
    hostPort.onmessage = (event) => {
      if (event.data?.type === "lp-launch") resolve(event.data);
    };
  });
  const send = (kind, payload, id) => hostPort.postMessage({ ...launch.identity, request_id: id, kind, payload });

  send("ready", {}, "r-ready");
  // Pre-first-frame heights: an early 24px flash followed by the real 371px height must not apply
  // before first_frame, and the latest value (371px) must apply atomically on first_frame.
  send("content_size", { width: 390, height: 24 }, "size-early-1");
  send("content_size", { width: 390, height: 371 }, "size-early-2");
  for (let i = 0; i < 5; i++) await pause();
  assert.deepEqual(heights, [], "pre-first-frame content_size must not resize before first_frame");

  send("first_frame", { state_revision: 0 }, "r-ff");
  await eventually(() => statuses.at(-1) === "ready");
  assert.deepEqual(heights, [371], "latest pre-first-frame content_size applies once on first_frame");
  assert.equal(frame.style.height, "371px");
  assert.equal(frame.style.position, "");
  handle.dispose();
  hostPort.close();
});

test("prewarmAegisRuntime caches verified runtime assets for later mounts until released", async () => {
  releasePrewarmedAegisRuntime();
  const data = uiFixture();
  let reads = 0;
  const reader = async (_runtime, key) => {
    reads++;
    return data.files[key];
  };
  try {
    const warmed = await prewarmAegisRuntime({
      runtime: data.artifact.runtime,
      bridgeVersion: data.artifact.bridge_version,
      readRuntimeAsset: reader,
    });
    assert.deepEqual(warmed, { ok: true });
    assert.equal(reads, 5, "prewarm reads manifest + 4 runtime files once");

    // Second prewarm for the same verified runtime is a no-op.
    assert.deepEqual(await prewarmAegisRuntime({
      runtime: data.artifact.runtime,
      bridgeVersion: data.artifact.bridge_version,
      readRuntimeAsset: reader,
    }), { ok: true });
    assert.equal(reads, 5);

    // Subsequent loadRuntime / mountAegis adopts the prewarmed bundle with zero extra reads.
    const adopted = await loadRuntime(
      options(data, { readRuntimeAsset: async () => { throw new Error("should adopt prewarmed bundle"); } }),
      data.artifact,
      new AbortController().signal,
    );
    assert.ok(adopted.bootstrapHtml.length > 0);
    assert.equal(reads, 5);

    // Releasing drops the cached bundle so subsequent loads read fresh.
    releasePrewarmedAegisRuntime();
    let freshReads = 0;
    await loadRuntime(
      options(data, { readRuntimeAsset: async (_runtime, key) => { freshReads++; return data.files[key]; } }),
      data.artifact,
      new AbortController().signal,
    );
    assert.equal(freshReads, 5);

    // A tampered prewarm fails cleanly without caching.
    const bad = await prewarmAegisRuntime({
      runtime: data.artifact.runtime,
      bridgeVersion: data.artifact.bridge_version,
      readRuntimeAsset: async (_runtime, key) => key === "manifest.json" ? bytes("{}") : data.files[key],
    });
    assert.deepEqual(bad, { ok: false, code: "manifest_hash_mismatch" });
  } finally {
    releasePrewarmedAegisRuntime();
  }
});

test("cancelling an in-flight prewarm lets a waiting mount retry with its own reader", async () => {
  releasePrewarmedAegisRuntime();
  const data = uiFixture();
  try {
    for (const cancelMode of ["signal", "release"]) {
      releasePrewarmedAegisRuntime();
      let prewarmReadStarted;
      const started = new Promise((resolve) => { prewarmReadStarted = resolve; });
      const prewarmAbort = new AbortController();
      const prewarmPromise = prewarmAegisRuntime({
        runtime: data.artifact.runtime,
        bridgeVersion: data.artifact.bridge_version,
        signal: prewarmAbort.signal,
        readRuntimeAsset: (_runtime, _key, { signal }) => new Promise((_resolve, reject) => {
          prewarmReadStarted();
          signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        }),
      });
      await started;

      let mountReads = 0;
      const mountAbort = new AbortController();
      const mountPromise = loadRuntime(
        options(data, {
          readRuntimeAsset: async (_runtime, key) => {
            mountReads++;
            return data.files[key];
          },
        }),
        data.artifact,
        mountAbort.signal,
      );

      if (cancelMode === "signal") prewarmAbort.abort();
      else releasePrewarmedAegisRuntime();

      const [warmResult, mountedAssets] = await Promise.all([prewarmPromise, mountPromise]);
      assert.deepEqual(warmResult, { ok: false, code: "cancelled" }, `prewarm should report cancelled (${cancelMode})`);
      assert.ok(mountedAssets.bootstrapHtml.length > 0, `waiting mount should recover via its own reader (${cancelMode})`);
      assert.equal(mountReads, 5, `waiting mount should read all 5 assets via its own reader (${cancelMode})`);
    }
  } finally {
    releasePrewarmedAegisRuntime();
  }
});
