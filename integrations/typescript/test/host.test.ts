import assert from "node:assert/strict";
import test from "node:test";

import type { ActionEvent } from "@littlepress/ui-foundation-contracts";

import { HostActionError, HostBridge, IdempotencyConflictError } from "../src/host.js";
import { artifact, request } from "./helpers.js";

test("Host bridge creates correlated events and invokes a Partner handler once", async () => {
  let calls = 0;
  let received: ActionEvent | undefined;
  const host = new HostBridge();
  host.register("reservation.slot.select", async (event) => {
    calls += 1;
    received = event;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { accepted: true };
  });
  const surface = host.attach(request(), artifact());
  const invocation = {
    invocationId: "invoke_dsh_001",
    actionName: "reservation.slot.select",
    itemId: "slot_1945",
    payload: { item_id: "slot_1945" },
  };

  const [first, duplicate] = await Promise.all([surface.dispatch(invocation), surface.dispatch(invocation)]);
  const reattached = await host.attach(request(), artifact()).dispatch(invocation);

  assert.deepEqual(first, { accepted: true });
  assert.deepEqual(duplicate, first);
  assert.deepEqual(reattached, first);
  assert.equal(calls, 1);
  assert.equal(received?.request_id, "req_dsh_001");
  assert.equal(received?.run_id, "run_dsh_001");
  assert.equal(received?.surface_id, "surface_dsh_001");
  assert.equal(received?.revision, 0);
  assert.equal(received?.item_id, "slot_1945");
});

test("Host bridge rejects unknown actions, bad payloads, and invocation conflicts", async () => {
  const host = new HostBridge();
  host.register("reservation.slot.select", () => ({ accepted: true }));
  const surface = host.attach(request(), artifact());

  assert.throws(
    () => surface.dispatch({ actionName: "payment.charge", payload: {}, invocationId: "invoke_unknown" }),
    HostActionError,
  );
  assert.throws(
    () => surface.dispatch({
      actionName: "reservation.slot.select",
      payload: { item_id: 42 },
      itemId: "slot_1945",
      invocationId: "invoke_bad_payload",
    }),
    HostActionError,
  );
  assert.throws(
    () => surface.dispatch({
      actionName: "reservation.slot.select",
      payload: { item_id: "slot_forged" },
      itemId: "slot_1945",
      invocationId: "invoke_forged_item",
    }),
    /must match the renderer itemId/u,
  );
  assert.throws(
    () => surface.dispatch({
      actionName: "reservation.slot.select",
      payload: { item_id: "slot_1945" },
      invocationId: "invoke_missing_item",
    }),
    /requires a stable itemId/u,
  );

  await surface.dispatch({
    actionName: "reservation.slot.select",
    payload: { item_id: "slot_1945" },
    itemId: "slot_1945",
    invocationId: "invoke_conflict",
  });
  assert.throws(
    () => surface.dispatch({
      actionName: "reservation.slot.select",
      payload: { item_id: "slot_2015" },
      itemId: "slot_2015",
      invocationId: "invoke_conflict",
    }),
    IdempotencyConflictError,
  );
});

test("Host bridge rejects forged request correlation before creating a surface bridge", () => {
  const host = new HostBridge();
  assert.throws(
    () => host.attach(request(), { ...artifact(), request_id: "req_forged_001" }),
    /request_id does not match/u,
  );
});

// Parity with the Python bridge: request validation refuses a $ref that resolves nowhere,
// and a schema that reached the bridge some other way still ends in HostActionError.
test("Host bridge refuses a payload schema whose $ref does not resolve", () => {
  const original = request();
  const surface = new HostBridge().attach(original, artifact());
  const action = original.actions.allowed[0]!;
  action.payload_schema = {
    ...action.payload_schema,
    properties: { item_id: { $ref: "#/$defs/missing" } },
  };
  assert.throws(
    () => surface.createActionEvent({
      actionName: "reservation.slot.select",
      itemId: "slot_1945",
      payload: { item_id: "slot_1945" },
    }),
    (error: unknown) => error instanceof HostActionError
      && /registered action payload_schema is invalid/.test(error.message),
  );
});
