import assert from "node:assert/strict";
import test from "node:test";
import { authoringGuide, authoringGuideSha256, type Typesetter } from "@littlepress/generation-answer";
import type { AnswerCompileRequest } from "@littlepress/ui-foundation-contracts";
import { CloudAnswerCompiler, CloudHttpError, CloudProtocolError } from "@littlepress/harness-integrations";
import { LocalAnswerCompiler } from "../src/local-compiler.js";

const noMath = { typeset: async () => ({ status: "unavailable" as const, code: "test" }) } as unknown as Typesetter;
const noScripts = { check: async () => ({ status: "unavailable" as const, code: "test" }) };
const request = (overrides: Partial<AnswerCompileRequest> = {}): AnswerCompileRequest => ({
  contract_version: "1.0", request_id: "req_1", surface_id: "ans_1", revision: 1,
  answer: "Hello **world**.", done: true, locale: "en", format: "lp-mdx", ...overrides,
});

test("LocalAnswerCompiler serves the authoring guide and compiles without a network", async (t) => {
  const fetchMock = t.mock.method(globalThis, "fetch", async () => { throw new Error("no network expected"); });
  const compiler = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  assert.equal(await compiler.getAuthoringGuide(), authoringGuide());
  assert.equal(authoringGuideSha256().length, 64);
  const artifact = await compiler.compile(request());
  assert.equal(artifact.surface_id, "ans_1");
  assert.equal(artifact.revision, 1);
  assert.equal(artifact.request_id, "req_1");
  assert.equal(fetchMock.mock.callCount(), 0);
});

test("LocalAnswerCompiler has the CloudAnswerCompiler call surface", () => {
  const local: Pick<CloudAnswerCompiler, "compile" | "getAuthoringGuide"> = new LocalAnswerCompiler();
  assert.equal(typeof local.compile, "function");
  assert.equal(typeof local.getAuthoringGuide, "function");
});

test("LocalAnswerCompiler maps a rejected request to the CloudHttpError the service raises", async () => {
  const compiler = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  await assert.rejects(compiler.compile(request({ answer: "" , contract_version: "0.0" as "1.0" })), (error: unknown) => {
    assert.ok(error instanceof CloudHttpError);
    assert.equal(error.status, 422);
    assert.equal(error.error?.code, "validation");
    assert.equal(error.error?.retryable, false);
    assert.ok(error.error?.details?.[0]?.code);
    assert.ok(error.error?.details?.[0]?.path);
    return true;
  });
});

test("LocalAnswerCompiler honours an aborted signal", async () => {
  const compiler = new LocalAnswerCompiler({ typesetter: noMath, scripts: noScripts });
  await assert.rejects(compiler.compile(request(), AbortSignal.abort()));
  await assert.rejects(compiler.getAuthoringGuide(AbortSignal.abort()));
});

test("LocalAnswerCompiler rejects at once when aborted during a compile", async () => {
  const slowMath = { typeset: () => new Promise<never>(() => {}) };
  const compiler = new LocalAnswerCompiler({ typesetter: slowMath, scripts: noScripts });
  const controller = new AbortController();
  const pending = compiler.compile(request({ answer: "Area $x^2$." }), controller.signal);
  controller.abort(new Error("newer question"));
  await assert.rejects(pending, /newer question/);
});

test("LocalAnswerCompiler reports other compiler failures as CloudProtocolError", async () => {
  const brokenMath = { typeset: async () => { throw new Error("engine crashed"); } };
  const compiler = new LocalAnswerCompiler({ typesetter: brokenMath, scripts: noScripts });
  await assert.rejects(compiler.compile(request({ answer: "Area $x^2$." })), (error: unknown) =>
    error instanceof CloudProtocolError && /Local answer compile failed: engine crashed/.test(error.message));
});
