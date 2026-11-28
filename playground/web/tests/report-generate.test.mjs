import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { requestProblemText } from "../src/playground/flow/report/generateText.ts";
import { failureStep, readRunSummary } from "../src/playground/flow/report/reportRunDisplay.ts";
import { materialNoteText, materialSource, materialSourceText } from "../src/playground/flow/report/reportText.ts";
import {
  checkReportRequest,
  dataChars,
  describeReportRequest,
  parseReportRequest,
  requestLimits,
} from "../src/playground/flow/report/reportRequest.ts";

const catalog = JSON.parse(await readFile(new URL("../public/presets/report/catalog.json", import.meta.url), "utf8"));
const codes = (problems) => problems.map((problem) => `${problem.code}@${problem.path}`);
const toolRequest = () => ({
  question: "Which channel sold the most yesterday?",
  locale: "en",
  answer: "Web sold the most yesterday.",
  data: [
    { tool: "get_channel_sales", arguments: { day: "2026-09-24" }, result: { channels: [{ channel: "Web", sales: 1200 }] } },
    { tool: "get_refunds", arguments: { day: "2026-09-24" }, result: { refunds: 40 } },
  ],
  sources: [{ id: "mock-orders", label: "Mock orders", mock: true }],
});

test("every preset input passes the page request checks", () => {
  assert.equal(catalog.scenarios.length, 17);
  for (const scenario of catalog.scenarios) {
    assert.deepEqual(checkReportRequest(scenario.request), [], scenario.id);
  }
  assert.deepEqual(checkReportRequest(toolRequest()), []);
});

test("the request reader keeps the Host answer, tool data and sources", () => {
  const summary = describeReportRequest({ ...toolRequest(), instructions: "Keep it short." });
  assert.equal(summary.question, "Which channel sold the most yesterday?");
  assert.equal(summary.answer, "Web sold the most yesterday.");
  assert.deepEqual(summary.data.tools, [
    { name: "get_channel_sales", calls: 1 },
    { name: "get_refunds", calls: 1 },
  ]);
  assert.deepEqual(summary.sources, [{ label: "Mock orders", id: "mock-orders", mock: true }]);
});

test("invalid pasted requests report stable paths and readable messages", () => {
  assert.deepEqual(codes(parseReportRequest(" ").problems), ["missing@$"]);
  assert.deepEqual(codes(parseReportRequest("[1, 2]").problems), ["not_object@$"]);
  const problems = checkReportRequest({ question: " ", locale: "e", answer: 5, data: null });
  assert.deepEqual(codes(problems), ["blank@question", "missing@locale", "missing@answer"]);
  assert.match(requestProblemText(problems[0], (english) => english), /question/i);
});

test("a question alone is sent: Cloud has the model answer it before the report", () => {
  assert.deepEqual(checkReportRequest({ question: "Search today's US headlines and write a briefing", locale: "en" }), []);
  assert.deepEqual(parseReportRequest('{"question": "What is a margin?", "locale": "en", "data": null}'), {
    ok: true,
    value: { question: "What is a margin?", locale: "en", data: null },
  });
});

test("a report written from the model's own material carries its note in both languages", () => {
  const english = (text) => text;
  const chinese = (_english, text) => text;
  const knowledge = { sources: [{ id: "model-knowledge", label: "模型知识", mock: false }] };
  const sample = { sources: [{ id: "sample-data", label: "示例数据", mock: true }] };
  assert.equal(materialNoteText(knowledge, chinese), "仅使用模型知识回答，答案可能不是最新");
  assert.equal(materialNoteText(knowledge, english), "Answered from the model's own knowledge only; it may not be up to date.");
  assert.equal(materialNoteText(sample, chinese), "数据为示例数据，仅作演示，并非真实数据");
  assert.equal(materialNoteText(sample, english), "The data is illustrative sample data, not real data.");
  // Reports with real material show no note: the Host's own sources, none at all, or a lookalike.
  for (const document of [
    {},
    { sources: [] },
    { sources: [{ id: "mock-orders", label: "Mock orders", mock: true }] },
    { sources: [{ id: "sample-data", label: "Sample", mock: false }] },
    { sources: [{ id: "model-knowledge", label: "Model knowledge", mock: false }, { id: "crm", label: "CRM", mock: false }] },
  ]) assert.equal(materialNoteText(document, english), null, JSON.stringify(document));
  assert.ok(catalog.entries.length > 0);
  for (const entry of catalog.entries) assert.equal(materialNoteText(entry.result.document, english), null, entry.id);
});

test("the strip above a report names where its material came from", () => {
  const english = (text) => text;
  const chinese = (_english, text) => text;
  const question = { question: "How did our regions sell this week?", locale: "en" };
  const knowledge = { sources: [{ id: "model-knowledge", label: "Model knowledge", mock: false }] };
  const sample = { sources: [{ id: "sample-data", label: "Illustrative sample data", mock: true }] };
  // Cloud names the model's material as the one source, even when the saved request holds its answer.
  assert.equal(materialSource(knowledge, question), "model_knowledge");
  assert.equal(materialSource(sample, { ...question, answer: "The model's answer.", data: { rows: [] } }), "sample_data");
  // Otherwise the request decides: an answer or data was provided, or only the question went out.
  assert.equal(materialSource({}, { ...question, answer: "Web sold the most." }), "provided");
  assert.equal(materialSource({ sources: [] }, { ...question, data: { revenue: 1 } }), "provided");
  assert.equal(materialSource({}, { ...question, answer: "  ", data: null }), "question_only");
  // Empty data is no material, as the service decides it (`has_material`); 0 and false are.
  assert.equal(materialSource({}, { ...question, data: {} }), "question_only");
  assert.equal(materialSource({}, { ...question, data: [] }), "question_only");
  assert.equal(materialSource({}, { ...question, data: "  " }), "question_only");
  assert.equal(materialSource({}, { ...question, data: 0 }), "provided");
  assert.equal(materialSource({}, { ...question, data: false }), "provided");
  assert.equal(materialSource({ sources: [{ id: "sample-data", label: "Sample", mock: false }] }, question), "question_only");
  // Every saved preset was written from material its request carried.
  for (const entry of catalog.entries) {
    const scenario = catalog.scenarios.find((item) => item.id === entry.scenarioId);
    assert.equal(materialSource(entry.result.document, scenario.request), "provided", entry.id);
  }
  assert.deepEqual(materialSourceText("sample_data", english), { value: "Sample data", note: "Illustrative, not real data" });
  assert.deepEqual(materialSourceText("model_knowledge", chinese), { value: "模型知识", note: "只发送了问题" });
  assert.deepEqual(materialSourceText("provided", english), { value: "Provided materials", note: "Answer or data in the request" });
  assert.deepEqual(materialSourceText("question_only", chinese), { value: "只有问题", note: "材料由模型补充" });
});

test("request limits and data size match the formal request contract", () => {
  assert.equal(dataChars({ note: "📈" }), 12);
  assert.equal(requestLimits.question, 1000);
  assert.equal(requestLimits.sources, 20);
});

test("legacy saved run details are read defensively", () => {
  assert.equal(readRunSummary(null), null);
  const summary = readRunSummary({
    run_id: "run-old",
    method: "model",
    usage: { provider: "gemini", model: "model-old", input_tokens: 10, output_tokens: 20 },
    timings_ms: { total: 125 },
    calls: [{ kind: "first", raw_text: "saved output", elapsed_ms: 100 }, { raw_text: 5 }],
  });
  assert.equal(summary.runId, "run-old");
  assert.equal(summary.reasoningTokens, null);
  assert.deepEqual(summary.calls, [
    { kind: "first", rawText: "saved output", elapsedMs: 100 },
    { kind: "call", rawText: "", elapsedMs: null },
  ]);
});

test("formal-only failures map to input or page display steps", () => {
  assert.equal(failureStep({ kind: "question_empty" }), "input");
  assert.equal(failureStep({ kind: "input_invalid", problems: [], pasted: true }), "input");
  assert.equal(failureStep({ kind: "unexpected", message: "failed" }), "page");
});
