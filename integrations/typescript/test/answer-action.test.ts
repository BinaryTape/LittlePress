import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import type { AnswerAction, SurfaceArtifact } from "@littlepress/contracts";

import { HostActionError, checkAnswerAction } from "../src/index.js";

// Shared with the Python SDK's tests, so both check every case the same way.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/answer-action-check.json", import.meta.url), "utf8")) as {
  actions: AnswerAction[];
  answer: SurfaceArtifact;
  cases: {
    name: string;
    action_name: string;
    payload: unknown;
    answer: boolean;
    append_messages?: SurfaceArtifact["messages"];
    error: string | null;
    secret?: string;
  }[];
};

function thrown(run: () => unknown): HostActionError {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof HostActionError);
    return error;
  }
  assert.fail("expected a HostActionError");
}

for (const testCase of fixture.cases) {
  test(`checkAnswerAction: ${testCase.name}`, () => {
    const answer = { ...fixture.answer, messages: [...fixture.answer.messages, ...(testCase.append_messages ?? [])] };
    const options = testCase.answer ? { answer } : {};
    const run = () => checkAnswerAction(fixture.actions, testCase.action_name, testCase.payload, options);
    if (testCase.error === null) {
      assert.equal(run().name, testCase.action_name);
      return;
    }
    const { message } = thrown(run);
    assert.ok(message.includes(testCase.error), message);
    if (testCase.secret) assert.ok(!message.includes(testCase.secret), message);
  });
}

test("checkAnswerAction returns the declared action", () => {
  const action = checkAnswerAction(fixture.actions, "book_table", { venue: "harbour", guests: 3 }, { answer: fixture.answer });
  assert.equal(action, fixture.actions[2]);
});

test("an answer update that replaces a button removes its action", () => {
  const answer = structuredClone(fixture.answer);
  const components = (answer.messages[0]!.createSurface as { components: Record<string, unknown>[] }).components;
  const { tapAction: _dropped, ...button } = components.find((component) => component.id === "b2")!;
  answer.messages.push({ version: "v1.0", updateComponents: { surfaceId: answer.surface_id, components: [button] } });
  assert.match(
    thrown(() => checkAnswerAction(fixture.actions, "confirm_order", { id: "A" }, { answer })).message,
    /not offered by this answer/,
  );
});

test("answer actions are checked as the compile request checks them", () => {
  const action = fixture.actions[0]!;
  assert.match(thrown(() => checkAnswerAction([action, action], "confirm_order", { id: "A" })).message, /invalid at \/actions\./);
  const open = { ...action, payload_schema: { type: "object" } };
  assert.match(thrown(() => checkAnswerAction([open], "confirm_order", { id: "A" })).message, /invalid at \/actions\/0/);
  assert.match(
    thrown(() => checkAnswerAction(action as unknown as AnswerAction[], "confirm_order", { id: "A" })).message,
    /must be a list/,
  );
});

test("an answer that is not an artifact is refused", () => {
  const answer = { messages: [] } as unknown as SurfaceArtifact;
  assert.match(
    thrown(() => checkAnswerAction(fixture.actions, "confirm_order", { id: "A" }, { answer })).message,
    /not a valid SurfaceArtifact/,
  );
});
