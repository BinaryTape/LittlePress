import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { acceptReportDocument, checkReportDocument } from "../src/playground/flow/report/reportLoader.ts";

// A fixed historical document keeps malformed-field tests independent of model bakes.
const sampleEntry = JSON.parse(await readFile(new URL("./fixtures/report-hand-authored.json", import.meta.url), "utf8")).entry;
const sample = () => structuredClone(sampleEntry.result.document);
const components = (document) => document.body.messages[0].createSurface.components;
const byId = (document, id) => components(document).find((component) => component.id === id);
const codes = (problems) => problems.map((problem) => `${problem.code}@${problem.path}`);

/** Reads the body the way the renderer does, closely enough for the loader's last check. */
const readBody = (body) => ({
  surfaceId: body.messages[0].createSurface.surfaceId,
  components: Object.fromEntries(body.messages[0].createSurface.components.map((component) => [component.id, component])),
});

test("the hand-authored sample passes every check", () => {
  assert.deepEqual(checkReportDocument(sample()), []);
});

test("missing fields and an unknown format version are reported by path", () => {
  const document = sample();
  delete document.question;
  document.data.input_id = " ";
  document.sources[1].mock = "yes";
  assert.deepEqual(codes(checkReportDocument(document)), ["missing@question", "missing@data.input_id", "missing@sources[1]"]);
  assert.deepEqual(codes(checkReportDocument({ ...sample(), format_version: "1" })), ["unsupported_version@format_version"]);
  assert.deepEqual(codes(checkReportDocument(null)), ["missing@$"]);
});

test("a report may name no source and list no issue, but it names its input", () => {
  const document = sample();
  for (const field of ["sources", "issues"]) delete document[field];
  assert.deepEqual(checkReportDocument(document), []);
  assert.deepEqual(checkReportDocument({ ...document, sources: [], issues: [] }), []);
  const noInput = sample();
  noInput.data = {};
  assert.deepEqual(codes(checkReportDocument(noInput)), ["missing@data.input_id"]);
});

test("issues are what a reader must check: a known kind and words for each", () => {
  const conflict = { kind: "conflict", message: "The Host's answer says profit rose; the data shows it fell." };
  const gap = { kind: "missing_context", message: "Refund reasons are not in the data." };
  assert.deepEqual(checkReportDocument({ ...sample(), issues: [conflict, gap] }), []);
  assert.deepEqual(codes(checkReportDocument({ ...sample(), issues: "check the refunds" })), ["missing@issues"]);
  assert.deepEqual(codes(checkReportDocument({ ...sample(), issues: [conflict, { kind: "warning", message: "x" }, { kind: "conflict", message: " " }, "x"] })), [
    "missing@issues[1]",
    "missing@issues[2]",
    "missing@issues[3]",
  ]);
});

test("sources may be empty; each named source is whole and named once", () => {
  assert.deepEqual(checkReportDocument({ ...sample(), sources: [] }), []);
  assert.deepEqual(codes(checkReportDocument({ ...sample(), sources: "mock" })), ["missing@sources"]);
  const twice = sample();
  twice.sources[1].id = twice.sources[0].id;
  assert.deepEqual(codes(checkReportDocument(twice)), ["duplicate@sources"]);
});

test("a blank question, issue message or source label is refused", () => {
  const withText = (text) => {
    const document = sample();
    document.question = text;
    document.issues = [{ kind: "conflict", message: text }];
    document.sources[0].label = text;
    return checkReportDocument(document);
  };
  for (const blank of [" ", " \u3000", "\t\n"]) {
    assert.deepEqual(codes(withText(blank)), ["missing@question", "missing@sources[0]", "missing@issues[0]"], JSON.stringify(blank));
  }
});

test("a repeated title is found after trimming both", () => {
  const document = sample();
  byId(document, "text_20").text = ` ${document.title}\n`;
  assert.deepEqual(codes(checkReportDocument(document)), ["title_repeated@body.text_20"]);
});

test("section ids and targets must be unique", () => {
  const document = sample();
  document.sections[1].id = document.sections[0].id;
  document.sections[2].target = { ...document.sections[1].target };
  const problems = codes(checkReportDocument(document));
  assert.ok(problems.includes("duplicate@sections"));
  assert.equal(problems.filter((problem) => problem === "duplicate@sections").length, 2);
});

test("every section must point at a once-drawn heading in this body, with the same text, in order", () => {
  const otherSurface = sample();
  otherSurface.sections[0].target.surface_id = "widget.other";
  assert.deepEqual(codes(checkReportDocument(otherSurface)), ["other_surface@sections[0].target.surface_id"]);

  const missing = sample();
  missing.sections[3].target.component_id = "title_99";
  assert.deepEqual(codes(checkReportDocument(missing)), ["target_missing@sections[3].target.component_id"]);

  const notHeading = sample();
  notHeading.sections[0].target.component_id = "text_03";
  assert.deepEqual(codes(checkReportDocument(notHeading)), ["target_not_heading@sections[0].target.component_id"]);

  const bound = sample();
  byId(bound, "title_02").text = { path: "/data/title" };
  assert.deepEqual(codes(checkReportDocument(bound)), ["target_not_heading@sections[0].target.component_id"]);

  const renamed = sample();
  renamed.sections[1].title = "Key measures";
  assert.deepEqual(codes(checkReportDocument(renamed)), ["target_text_differs@sections[1].title"]);

  const swapped = sample();
  [swapped.sections[0], swapped.sections[1]] = [swapped.sections[1], swapped.sections[0]];
  assert.deepEqual(codes(checkReportDocument(swapped)), ["target_out_of_order@sections[1]"]);

  const orphan = sample();
  byId(orphan, "column_18").children = byId(orphan, "column_18").children.filter((id) => id !== "title_19");
  assert.deepEqual(codes(checkReportDocument(orphan)), ["target_missing@sections[4].target.component_id"]);
});

test("a heading inside a repeated row cannot be a section", () => {
  const document = sample();
  const column = byId(document, "column_18");
  column.children = { componentId: "title_19", path: "/data/rows" };
  assert.deepEqual(codes(checkReportDocument(document)), ["target_repeated@sections[4].target.component_id"]);
});

test("a message for another surface and a repeated document title are rejected", () => {
  const document = sample();
  document.body.messages.push({ version: "v1.0", updateDataModel: { surfaceId: "widget.other", path: "/", value: {} } });
  byId(document, "text_20").text = document.title;
  assert.deepEqual(codes(checkReportDocument(document)), [
    "other_surface@body.messages[1].updateDataModel.surfaceId",
    "title_repeated@body.text_20",
  ]);
});

test("two sections may share a title; each still points at its own heading", () => {
  const document = sample();
  for (const [index, id] of [[2, "title_10"], [3, "title_15"]]) {
    byId(document, id).text = "Details";
    document.sections[index].title = "Details";
  }
  assert.deepEqual(checkReportDocument(document), []);
});

const where = "presets/report/catalog.json (marketing-profit-conflict)";
const accept = (document, read = readBody) => acceptReportDocument(document, read, where);

test("a document is accepted when the checks and the renderer agree", () => {
  const result = accept(sample());
  assert.equal(result.ok, true);
  assert.equal(result.value.report_id, "marketing-profit-conflict");
});

test("each kind of bad document gives its own failure", () => {
  const edited = sample();
  byId(edited, edited.sections[0].target.component_id).text = "Overview";
  const invalid = accept(edited);
  assert.equal(invalid.failure.kind, "invalid");
  assert.equal(invalid.failure.path, where);
  assert.ok(invalid.failure.problems.some((problem) => problem.code === "target_text_differs"));

  assert.deepEqual(accept(sample(), () => null).failure, { kind: "body_unreadable", path: where });
  assert.deepEqual(accept(sample(), () => { throw new Error("bad pin"); }).failure, { kind: "body_unreadable", path: where });
  const partial = accept(sample(), (body) => ({ ...readBody(body), components: {} }));
  assert.deepEqual(partial.failure, { kind: "body_unreadable", path: where });
});
