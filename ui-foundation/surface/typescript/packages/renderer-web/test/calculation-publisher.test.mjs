import test from "node:test";
import assert from "node:assert/strict";
import { calculationSnapshotFor } from "../src/controls/calculationPublisher.ts";

test("an equal calculation snapshot returns the previous object, so the setter is skipped", () => {
  const previous = { surfaceId: "quote", snapshot: '[{"total":"42"}]' };
  assert.strictEqual(calculationSnapshotFor(previous, "quote", previous.snapshot), previous);
});

test("a changed value publishes a new snapshot", () => {
  const previous = { surfaceId: "quote", snapshot: '[{"total":"42"}]' };
  const next = calculationSnapshotFor(previous, "quote", '[{"total":"84"}]');
  assert.notStrictEqual(next, previous);
  assert.deepEqual(next, { surfaceId: "quote", snapshot: '[{"total":"84"}]' });
});

test("a new surface is not equal to the prior surface even with identical values", () => {
  const previous = { surfaceId: "old", snapshot: '[{"total":"42"}]' };
  const next = calculationSnapshotFor(previous, "new", previous.snapshot);
  assert.notStrictEqual(next, previous);
  assert.equal(next.surfaceId, "new");
});
