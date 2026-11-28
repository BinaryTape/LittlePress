import test from "node:test";
import assert from "node:assert/strict";
import {
  FOLLOW_UP_ACTION_NAME,
  MAX_INSTRUCTIONS,
  artifactData,
  followUpInstructions,
  followUpPick,
  withFollowUpAction,
} from "../src/playground/flow/widget/followUp.ts";

const own = (name) => ({ name, label: name, risk: "low", loading_behavior: "none", invokes_model: false, payload_schema: {}, payload_bindings: {} });

test("the next-step action joins the Host's own once, and never past eight", () => {
  assert.deepEqual(withFollowUpAction([]).map((action) => action.name), [FOLLOW_UP_ACTION_NAME]);
  const twice = withFollowUpAction(withFollowUpAction([own("hotel.open")]));
  assert.deepEqual(twice.map((action) => action.name), ["hotel.open", FOLLOW_UP_ACTION_NAME]);
  const full = Array.from({ length: 8 }, (_, index) => own(`a.${index}`));
  assert.equal(withFollowUpAction(full).length, 8);
});

test("only the next-step action with a label is a pick", () => {
  assert.deepEqual(followUpPick(FOLLOW_UP_ACTION_NAME, { id: "cheapest", label: " The cheapest one " }), { id: "cheapest", label: "The cheapest one" });
  assert.equal(followUpPick("hotel.open", { id: "x", label: "y" }), null);
  assert.equal(followUpPick(FOLLOW_UP_ACTION_NAME, { id: "x", label: " " }), null);
  assert.equal(followUpPick(FOLLOW_UP_ACTION_NAME, null), null);
});

test("the card's data is read from its surface", () => {
  assert.deepEqual(artifactData({ messages: [{ createSurface: { dataModel: { data: { v0: "Four stays" } } } }] }), { v0: "Four stays" });
  assert.equal(artifactData(null), null);
  assert.equal(artifactData({ messages: [] }), null);
});

test("earlier turns lead the instructions; sample data stays made up; the reader's own come last, whole", () => {
  const text = followUpInstructions({
    turns: [{ question: "Which stays?", pick: "The cheapest one" }, { question: null, pick: "For two people" }],
    data: { v0: "Riverside House" },
    source: "sample_data",
    own: "Keep it short.",
  });
  assert.match(text, /^Earlier in this conversation:\n- The user asked: Which stays\?\n- Then the user picked: The cheapest one\n- Then the user picked: For two people\n/);
  assert.match(text, /illustrative sample data\. It is made up, not real/);
  assert.match(text, /Riverside House/);
  assert.ok(text.endsWith("\n\nKeep it short."));
  const knowledge = followUpInstructions({ turns: [{ question: "q", pick: "p" }], data: null, source: "model_knowledge", own: null });
  assert.doesNotMatch(knowledge, /made up/);
  const long = followUpInstructions({ turns: [{ question: "q".repeat(9_000), pick: "p" }], data: "x".repeat(20_000), source: null, own: "Mine." });
  assert.ok(long.length <= MAX_INSTRUCTIONS);
  assert.ok(long.endsWith("\n\nMine."));
});

test("when space runs short the data is cut after whole records and the oldest turns go first", () => {
  const records = Array.from({ length: 40 }, (_, index) => ({ id: `stay-${index}`, title: `Stay ${index}`, meta: "S$180 a night · free cancellation" }));
  const turns = Array.from({ length: 6 }, (_, index) => ({ question: index === 0 ? "Which stays?" : null, pick: `Pick ${index} `.padEnd(300, "x") }));
  const text = followUpInstructions({ turns, data: { v4: records }, source: "sample_data", own: "o".repeat(8_000) });
  assert.ok(text.length <= MAX_INSTRUCTIONS);
  assert.ok(text.endsWith("o".repeat(8_000)));
  // What stays: the note that the data is made up, the last pick and the closing line.
  assert.match(text, /It is made up, not real/);
  assert.match(text, /- Then the user picked: Pick 5 /);
  assert.match(text, /The question below is the user's last pick\.\n\no/);
  // The data is cut after a whole record, never inside one.
  const data = text.split("\n").find((line) => line.startsWith("{"));
  assert.ok(data === undefined || /\}…$|\]…$|\}$/.test(data), data);
  // The oldest turn gave way first.
  assert.doesNotMatch(text, /The user asked: Which stays\?/);
});

test("instructions so long that the note and the last pick cannot fit stop the pick instead of dropping them", () => {
  assert.equal(followUpInstructions({ turns: [{ question: "q", pick: "p" }], data: { v0: "x" }, source: "sample_data", own: "o".repeat(9_900) }), null);
});
