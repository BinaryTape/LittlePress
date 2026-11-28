import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HISTORY_LIMIT, clearRuns, deleteRun, historyKey, listRuns, readRun, saveRun, saveRunUsage,
} from "../src/playground/flow/history/localHistory.ts";

const usage = { provider: "test", model: "test/model", input_tokens: 3, output_tokens: 4, reasoning_tokens: null, estimated_cost_usd: 0.002, model_calls: 1 };

const run = (id, product = "report", extra = {}) => ({
  run_id: id, product, title: `Title ${id}`, created_at: "2026-10-22T08:00:00Z", completed_at: "2026-10-22T08:00:05Z",
  model: "test/model", engine: "live", usage: null, request: { question: `Q ${id}` }, artifact: { report: {}, answer: null },
  material_source: null, ...extra,
});

/** A Storage stand-in; `limit` makes setItem throw the browser's quota error past that many characters. */
function memoryStorage({ limit = Infinity, broken = false } = {}) {
  const values = new Map();
  return {
    values,
    getItem(key) { if (broken) throw new DOMException("denied", "SecurityError"); return values.has(key) ? values.get(key) : null; },
    setItem(key, value) {
      if (broken) throw new DOMException("denied", "SecurityError");
      if (value.length > limit) throw new DOMException("full", "QuotaExceededError");
      values.set(key, value);
    },
    removeItem(key) { if (broken) throw new DOMException("denied", "SecurityError"); values.delete(key); },
  };
}

test("saved runs list newest first, per page, searched by title and paged", () => {
  const storage = memoryStorage();
  for (let index = 0; index < 25; index += 1) assert.deepEqual(saveRun(storage, run(`r${index}`)), { ok: true, value: undefined });
  saveRun(storage, run("w1", "widget"));
  const first = listRuns(storage, { product: "report" });
  assert.equal(first.ok, true);
  assert.equal(first.value.items.length, 20);
  assert.equal(first.value.items[0].id, "r24");
  assert.equal(first.value.next, "r5");
  const second = listRuns(storage, { product: "report", before: first.value.next });
  assert.deepEqual(second.value.items.map((item) => item.id), ["r4", "r3", "r2", "r1", "r0"]);
  assert.equal(second.value.next, null);
  assert.deepEqual(listRuns(storage, { product: "report", q: " title R1" }).value.items.map((item) => item.id),
    ["r19", "r18", "r17", "r16", "r15", "r14", "r13", "r12", "r11", "r10", "r1"]);
  assert.deepEqual(listRuns(storage, { product: "widget" }).value.items.map((item) => item.id), ["w1"]);
  // Saving a run again moves it first instead of keeping two copies.
  saveRun(storage, run("r3"));
  const again = listRuns(storage, { product: "report", limit: 50 }).value.items.map((item) => item.id);
  assert.equal(again[0], "r3");
  assert.equal(again.filter((id) => id === "r3").length, 1);
});

test(`a page keeps at most ${HISTORY_LIMIT} runs, and a full store drops the oldest to make room`, () => {
  const storage = memoryStorage();
  for (let index = 0; index < HISTORY_LIMIT + 5; index += 1) saveRun(storage, run(`r${index}`));
  const kept = listRuns(storage, { product: "report", limit: 100 }).value.items;
  assert.equal(kept.length, HISTORY_LIMIT);
  assert.equal(kept.at(-1).id, "r5");

  const small = memoryStorage({ limit: 1500 });
  for (let index = 0; index < 10; index += 1) assert.equal(saveRun(small, run(`s${index}`)).ok, true);
  const left = listRuns(small, { product: "report", limit: 100 }).value.items.map((item) => item.id);
  assert.equal(left[0], "s9");
  assert.ok(left.length < 10 && left.length > 1, String(left.length));
  // A run too large for the store even alone fails plainly, and the older runs stay readable.
  const huge = saveRun(small, run("big", "report", { request: { question: "x".repeat(5000) } }));
  assert.deepEqual(huge, { ok: false, failure: "failed" });
  assert.equal(listRuns(small, { product: "report" }).value.items[0].id, "s9");
});

test("storage that is missing, refused or unreadable never throws", () => {
  for (const call of [() => listRuns(null, { product: "report" }), () => readRun(null, "report", "r"), () => saveRun(null, run("r")),
    () => deleteRun(null, "report", "r"), () => clearRuns(null, "report")]) {
    assert.deepEqual(call(), { ok: false, failure: "unavailable" });
  }
  const broken = memoryStorage({ broken: true });
  assert.deepEqual(listRuns(broken, { product: "report" }), { ok: false, failure: "failed" });
  assert.deepEqual(saveRun(broken, run("r")), { ok: false, failure: "failed" });
  assert.deepEqual(clearRuns(broken, "report"), { ok: false, failure: "failed" });
  assert.doesNotThrow(() => saveRunUsage(broken, "report", "r", usage));

  const odd = memoryStorage();
  odd.values.set(historyKey("report"), "{not json");
  assert.deepEqual(listRuns(odd, { product: "report" }), { ok: true, value: { items: [], next: null } });
  odd.values.set(historyKey("report"), JSON.stringify(["{}", JSON.stringify(run("ok")).replace(/}$/, ""), "nope"]));
  assert.deepEqual(listRuns(odd, { product: "report" }).value.items, []);
  assert.equal(saveRun(odd, run("fresh")).ok, true);
  assert.deepEqual(listRuns(odd, { product: "report" }).value.items.map((item) => item.id), ["fresh"]);
});

test("a run's detail keeps the request as it was sent, so large integers keep their digits", () => {
  const storage = memoryStorage();
  const sent = '{"question":"Q","data":{"id":12345678901234567890}}';
  saveRun(storage, run("big", "report", { request: JSON.parse(sent) }), sent);
  const detail = readRun(storage, "report", "big");
  assert.equal(detail.ok, true);
  assert.ok(detail.value.rawText.includes('"request":{"question":"Q","data":{"id":12345678901234567890}}'));
  assert.equal(detail.value.usage, null);
  assert.equal(detail.value.engine, "live");
  // The usage the service reports later is added without touching the request text.
  saveRunUsage(storage, "report", "big", usage);
  const updated = readRun(storage, "report", "big").value;
  assert.deepEqual(updated.usage, usage);
  assert.ok(updated.rawText.includes("12345678901234567890"));
  assert.deepEqual(readRun(storage, "report", "missing"), { ok: false, failure: "not_found" });
  assert.deepEqual(readRun(storage, "widget", "big"), { ok: false, failure: "not_found" });
  // A request text that is not a JSON object is ignored in favour of the parsed request.
  saveRun(storage, run("plain"), "[1,2]");
  assert.deepEqual(readRun(storage, "report", "plain").value.request, { question: "Q plain" });
});

test("deleting one run or a whole page; a run already gone counts as deleted", () => {
  const storage = memoryStorage();
  saveRun(storage, run("a"));
  saveRun(storage, run("b"));
  saveRun(storage, run("w", "widget"));
  assert.deepEqual(deleteRun(storage, "report", "a"), { ok: true, value: undefined });
  assert.deepEqual(deleteRun(storage, "report", "a"), { ok: true, value: undefined });
  assert.deepEqual(listRuns(storage, { product: "report" }).value.items.map((item) => item.id), ["b"]);
  assert.deepEqual(clearRuns(storage, "report"), { ok: true, value: undefined });
  assert.deepEqual(listRuns(storage, { product: "report" }).value.items, []);
  assert.deepEqual(listRuns(storage, { product: "widget" }).value.items.map((item) => item.id), ["w"]);
});
