import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readRunSummary } from "../src/playground/flow/report/reportRunDisplay.ts";
import { acceptReportDocument } from "../src/playground/flow/report/reportLoader.ts";
import { describeReportRequest } from "../src/playground/flow/report/reportRequest.ts";
import {
  filterReportPresets,
  loadReportPresetCatalog,
  orderReportPresets,
  parseReportPresetCatalog,
  reportPresetCatalogPath,
  reportPresetPath,
} from "../src/playground/flow/report/reportPresetCatalog.ts";
import { openPreset } from "../src/playground/flow/report/useReportPresets.ts";
import { reportPresetOrder } from "../src/playground/presetOrder.ts";

const catalogText = await readFile(new URL(`../public/${reportPresetCatalogPath}`, import.meta.url), "utf8");
const committed = () => JSON.parse(catalogText);
const legacySample = JSON.parse(await readFile(new URL("./fixtures/report-hand-authored.json", import.meta.url), "utf8"));
/** Reads the body the way the renderer does, closely enough for the loader's last check. */
const readBody = (body) => ({
  surfaceId: body.messages[0].createSurface.surfaceId,
  components: Object.fromEntries(body.messages[0].createSurface.components.map((component) => [component.id, component])),
});

test("the committed catalog parses, and every saved result passes the page's checks", () => {
  const catalog = parseReportPresetCatalog(committed());
  assert.ok(catalog);
  assert.equal(catalog.entries.length, 17);
  for (const entry of catalog.entries) {
    // Opening a demonstration must show the saved report, not a smoke-test draft
    // that lists field metadata instead of answering the preset's question.
    assert.notEqual(entry.provenance, "offline", `${entry.scenarioId}: offline draft in the demo catalog`);
    assert.ok(!entry.result.document.title.startsWith("离线草稿："), entry.scenarioId);
    const accepted = acceptReportDocument(entry.result.document, readBody, entry.scenarioId);
    assert.equal(accepted.ok, true, `${entry.scenarioId}: ${JSON.stringify(accepted.failure)}`);
    const run = "run" in entry.result ? readRunSummary(entry.result.run) : null;
    assert.ok(entry.result.answer.trim().length > 0, `${entry.scenarioId}: no chat answer`);
    if (!("run" in entry.result)) {
      assert.notEqual(entry.provenance, "hand_authored");
      assert.equal(run, null);
      assert.ok(entry.result.run_id);
    } else if (entry.provenance === "model") {
      assert.equal(run.model, entry.model);
      assert.equal(run.promptVersion, entry.promptVersion);
      assert.ok(run.calls.length >= 1 && run.calls.every((call) => call.rawText.length > 0));
    } else if (entry.provenance === "offline") {
      // The offline engine calls no model, so there is no raw output and nothing to pay.
      assert.equal(run.method, "offline_compile");
      assert.deepEqual(run.calls, []);
      assert.equal(run.costUsd, 0);
    } else {
      assert.equal(entry.provenance, "hand_authored");
      assert.equal(run, null);
    }
  }
});

test("the historical hand-authored sample stays readable with its original tool results", () => {
  const { scenario, entry } = legacySample;
  assert.equal(entry.provenance, "hand_authored");
  assert.equal(acceptReportDocument(entry.result.document, readBody, entry.scenarioId).ok, true);
  // The Host's tool results as they came back.
  assert.deepEqual(describeReportRequest(scenario.request).data.tools.map((tool) => tool.name), ["get_daily_totals", "get_channel_amounts", "get_channel_shares"]);
  assert.deepEqual(entry.result.document.issues.map((issue) => issue.kind), ["missing_context", "missing_context"]);
});

test("presets are listed flat in the Playground's display order, whatever the catalog order", () => {
  const scenarios = committed().scenarios;
  const ordered = orderReportPresets(scenarios);
  assert.deepEqual(ordered.map((scenario) => scenario.id), [...reportPresetOrder]);
  assert.deepEqual(orderReportPresets([...scenarios].reverse()).map((scenario) => scenario.id), [...reportPresetOrder]);
  assert.deepEqual(orderReportPresets([]), []);
});

test("search keeps the presets whose title, question or id hold every word, in page order", () => {
  const scenarios = committed().scenarios;
  const ids = (query) => filterReportPresets(scenarios, query).map((scenario) => scenario.id);
  assert.equal(filterReportPresets(scenarios, "  ").length, 17);
  assert.deepEqual(ids("fp&a"), ["fpa-1", "fpa-2", "fpa-3"]);
  // Every word must match; the question counts too, and case does not matter.
  assert.deepEqual(ids("CONTRIBUTION profit"), ["marketing-profit-conflict"]);
  assert.deepEqual(ids("fpa-3"), ["fpa-3"]);
  assert.deepEqual(ids("field service"), ["field-ops-1", "field-ops-2"]);
  assert.deepEqual(ids("no such preset"), []);
  // Filtering keeps the catalog order, so the switcher follows the list the reader sees.
  const some = ids("report");
  assert.ok(some.length > 1 && some.length < 17);
  assert.deepEqual(some, ids("").filter((id) => some.includes(id)));
});

test("a catalog with a missing or wrong field is refused as a whole", () => {
  const cases = {
    version: (catalog) => { catalog.version = 2; },
    notMock: (catalog) => { catalog.mock = false; },
    unknownGroup: (catalog) => { catalog.scenarios[1].group = "retail"; },
    noRequest: (catalog) => { delete catalog.scenarios[2].request; },
    repeatedPreset: (catalog) => { catalog.scenarios[3].id = catalog.scenarios[2].id; },
    orphanEntry: (catalog) => { catalog.entries[4].scenarioId = "nobody"; },
    twoEntries: (catalog) => { catalog.entries.push(catalog.entries[5]); },
    unknownProvenance: (catalog) => { catalog.entries[6].provenance = "guess"; },
    // Only a hand-authored result may come without a run record.
    runMissing: (catalog) => { catalog.entries[7].result.run = null; },
    handWithRun: (catalog) => { catalog.entries[0].result.run = catalog.entries[7].result.run; },
    badCost: (catalog) => { catalog.entries[8].costUsd = "cheap"; },
    noAnswer: (catalog) => { delete catalog.entries[9].result.answer; },
    blankAnswer: (catalog) => { catalog.entries[0].result.answer = " "; },
  };
  for (const [name, edit] of Object.entries(cases)) {
    const catalog = committed();
    edit(catalog);
    assert.equal(parseReportPresetCatalog(catalog), null, name);
  }
});

test("a newly SDK-baked public result needs only the formal ids and document", () => {
  const catalog = committed();
  const entry = catalog.entries.find((item) => item.provenance === "model");
  entry.result = {
    document: entry.result.document,
    answer: entry.result.answer,
    request_id: "preset-public-request",
    run_id: "run.public",
  };
  entry.costUsd = null;
  entry.timing.totalMs = null;
  const parsed = parseReportPresetCatalog(catalog);
  assert.ok(parsed);
  const opened = openPreset(parsed, entry.scenarioId);
  assert.equal(opened.ok, true);
  assert.equal(opened.value.answer, entry.result.answer);
  assert.equal(opened.value.run, null);
  assert.equal(opened.value.entry.result.run_id, "run.public");

  delete entry.result.request_id;
  assert.equal(parseReportPresetCatalog(catalog), null);
  entry.result.request_id = "preset-public-request";
  entry.result.trace = { raw: "must not be stored by the public bake" };
  assert.equal(parseReportPresetCatalog(catalog), null);
});

test("a preset without a saved result is allowed; the page offers Generate for it", () => {
  const catalog = committed();
  catalog.entries.splice(3, 1);
  assert.ok(parseReportPresetCatalog(catalog));
});

function fakeFetch(files) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const body = files[url];
    return body === undefined ? new Response("missing", { status: 404 }) : new Response(body, { status: 200 });
  };
  return { fetcher, calls };
}

test("loading reads one static file and names what went wrong", async () => {
  const url = `/${reportPresetCatalogPath}`;
  const { fetcher, calls } = fakeFetch({ [url]: catalogText });
  const loaded = await loadReportPresetCatalog("/", fetcher);
  assert.equal(loaded.ok, true);
  assert.deepEqual(calls.map((call) => [call.url, call.init.cache]), [[url, "no-cache"]]);
  assert.deepEqual((await loadReportPresetCatalog("/", fakeFetch({}).fetcher)).failure, { kind: "list_unreachable", status: 404 });
  assert.deepEqual((await loadReportPresetCatalog("/", fakeFetch({ [url]: "{not json" }).fetcher)).failure, { kind: "list_invalid" });
  assert.deepEqual((await loadReportPresetCatalog("/", fakeFetch({ [url]: "[]" }).fetcher)).failure, { kind: "list_invalid" });
  const offline = async () => { throw new TypeError("Failed to fetch"); };
  assert.deepEqual((await loadReportPresetCatalog("/", offline)).failure, { kind: "list_unreachable", status: null });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(loadReportPresetCatalog("/", fakeFetch({ [url]: catalogText }).fetcher, controller.signal), /Abort/);
});

test("language selects a complete saved catalog with the same stable preset ids", async () => {
  const chineseText = await readFile(new URL(`../public/${reportPresetPath("zh")}`, import.meta.url), "utf8");
  const chinese = parseReportPresetCatalog(JSON.parse(chineseText));
  const english = parseReportPresetCatalog(committed());
  assert.ok(chinese && english);
  assert.deepEqual(chinese.scenarios.map(s => s.id), english.scenarios.map(s => s.id));
  assert.equal(chinese.entries.length, english.entries.length);
  for (const [catalog, locale] of [[chinese, "zh-CN"], [english, "en"]]) {
    for (const scenario of catalog.scenarios) {
      assert.equal(scenario.request.locale, locale);
      assert.equal(openPreset(catalog, scenario.id).ok, true, scenario.id);
      const entry = catalog.entries.find(e => e.scenarioId === scenario.id);
      assert.equal(entry.provenance, "model");
      assert.match(entry.promptVersion, /^report-v17\+/);
    }
  }
  const url = `/${reportPresetPath("zh")}`;
  const {fetcher, calls} = fakeFetch({ [url]: chineseText });
  assert.equal((await loadReportPresetCatalog("/", fetcher, undefined, "zh")).ok, true);
  assert.deepEqual(calls.map(c => c.url), [url]);
});
