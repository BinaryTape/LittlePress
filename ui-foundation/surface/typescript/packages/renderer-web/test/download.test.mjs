import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import { applyMessages, createEmptyA2uiState } from "../dist/index.js";
import { rendererRegistry } from "../dist/internal/dsh.js";
import { downloadFile, downloadMime, MAX_DOWNLOAD_BYTES, safeDownloadFilename } from "../dist/answer/downloadExport.js";
import {
  createDownloadSession,
  downloadCopy,
  downloadProps,
  DownloadView,
  renderDownload,
  saveWithBlobUrl,
} from "../dist/answer/download.js";

const fixture = JSON.parse(await readFile(new URL("../../../../contracts/fixtures/renderer/download-export.json", import.meta.url), "utf8"));

function generated({ header, cell, rows }) {
  return [[header.char.repeat(header.count)], ...Array.from({ length: rows }, () => [cell.char.repeat(cell.count)])];
}

test("every fixture case writes exactly the shared bytes or refuses with the shared error", () => {
  assert.equal(fixture.limitBytes, MAX_DOWNLOAD_BYTES);
  for (const format of ["csv", "json"]) assert.equal(downloadMime(format), fixture.mime[format]);
  for (const entry of fixture.cases) {
    const data = entry.generate ? generated(entry.generate) : entry.data;
    const file = downloadFile(data, entry.format, entry.columns);
    if (entry.error) {
      assert.deepEqual(file, { ok: false, error: entry.error }, entry.name);
      continue;
    }
    assert.equal(file.ok, true, entry.name);
    assert.equal(file.mime, fixture.mime[entry.format]);
    const bytes = Buffer.from(file.bytes);
    if ("expected" in entry) {
      assert.deepEqual(bytes, Buffer.from(entry.expected, "utf8"), entry.name);
    } else {
      assert.equal(bytes.length, entry.expectedBytes, entry.name);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.expectedSha256, entry.name);
    }
  }
});

test("filenames are cleaned to the shared names", () => {
  for (const entry of fixture.filenames) {
    assert.equal(safeDownloadFilename(entry.input, entry.format), entry.expected, JSON.stringify(entry));
  }
  assert.equal(safeDownloadFilename(undefined, "csv"), "download.csv");
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

const POINTS = [{ x: 1, y: -2.5, label: "A" }, { x: 2, y: 0, label: "B, the second" }];

test("the Host's saveFile gets the name, MIME and bytes once, and a second tap while it is open does nothing", async () => {
  const statuses = [];
  const calls = [];
  const pending = deferred();
  const session = createDownloadSession((status) => statuses.push(status));
  const save = (name, mime, bytes) => { calls.push({ name, mime, text: Buffer.from(bytes).toString("utf8") }); return pending.promise; };
  const first = session.tap(POINTS, "csv", ["x", "y", "label"], "scatter.csv", save);
  assert.equal(session.busy, true);
  await session.tap(POINTS, "csv", ["x", "y", "label"], "scatter.csv", save);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { name: "scatter.csv", mime: "text/csv;charset=utf-8",
    text: '﻿x,y,label\r\n1,-2.5,A\r\n2,0,"B, the second"\r\n' });
  pending.resolve("saved");
  await first;
  assert.deepEqual(statuses, [{ kind: "saving" }, { kind: "saved", name: "scatter.csv" }]);
  assert.equal(session.busy, false);
});

test("a cancelled save is no error, a failed one is, and a refused file never reaches the Host", async () => {
  const statuses = [];
  const session = createDownloadSession((status) => statuses.push(status));
  await session.tap(POINTS, "json", ["x"], "p.json", async () => "cancelled");
  assert.deepEqual(statuses.at(-1), { kind: "idle" });
  await session.tap(POINTS, "json", ["x"], "p.json", async () => { throw new Error("disk full"); });
  assert.deepEqual(statuses.at(-1), { kind: "error", reason: "save_failed" });
  await session.tap(POINTS, "json", ["x"], "p.json", () => undefined);
  assert.deepEqual(statuses.at(-1), { kind: "saved", name: "p.json" });
  let called = false;
  await session.tap(POINTS, "csv", null, "p.csv", () => { called = true; });
  assert.deepEqual(statuses.at(-1), { kind: "error", reason: "invalid_data" });
  const huge = [["h"], ...Array.from({ length: 2000 }, () => ["a".repeat(1000)])];
  await session.tap(huge, "csv", null, "p.csv", () => { called = true; });
  assert.deepEqual(statuses.at(-1), { kind: "error", reason: "too_large" });
  assert.equal(called, false);
});

test("without a Host saveFile the browser downloads a Blob URL and the URL is revoked after", async () => {
  const appended = [];
  const revoked = [];
  const created = [];
  const originalDocument = globalThis.document;
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;
  globalThis.document = {
    body: { appendChild(node) { appended.push(node); } },
    createElement(tag) {
      assert.equal(tag, "a");
      return { style: {}, clicked: 0, removed: false, click() { this.clicked += 1; }, remove() { this.removed = true; } };
    },
  };
  URL.createObjectURL = (blob) => { created.push(blob); return "blob:test/1"; };
  URL.revokeObjectURL = (url) => revoked.push(url);
  try {
    const file = downloadFile(POINTS, "json", ["label", "x", "y"]);
    assert.equal(saveWithBlobUrl("points.json", file.mime, file.bytes), "saved");
    const [link] = appended;
    assert.equal(link.download, "points.json");
    assert.equal(link.href, "blob:test/1");
    assert.equal(link.clicked, 1);
    assert.equal(link.removed, true);
    assert.equal(created[0].type, "application/json");
    assert.equal(await created[0].text(), Buffer.from(file.bytes).toString("utf8"));
    assert.deepEqual(revoked, []);
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(revoked, ["blob:test/1"]);
  } finally {
    globalThis.document = originalDocument;
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
  }
});

function elements(node) {
  if (node === null || node === undefined || typeof node !== "object") return [];
  if (Array.isArray(node)) return node.flatMap(elements);
  if (typeof node.type === "function") return elements(node.type(node.props));
  return [node, ...elements(node.props?.children)];
}

function textOf(node) {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (!node || typeof node !== "object") return "";
  return textOf(node.props?.children);
}

const COMPONENT = { id: "b1", component: "LPDownload_Default", data: { path: "/data/points" }, format: "csv",
  filename: "../scatter.CSV", label: "Download CSV", columns: ["x", "y", "label"] };

test("the button carries its label, is held while the answer streams and reports each state", () => {
  const props = downloadProps(COMPONENT);
  assert.deepEqual(props, { format: "csv", label: "Download CSV", columns: ["x", "y", "label"], name: "scatter.csv" });
  const view = (status, streaming = false, chinese = false) =>
    elements(DownloadView({ label: props.label, format: "csv", status, streaming, text: downloadCopy(chinese), onTap() {} }));
  const idle = view({ kind: "idle" });
  const button = idle.find((node) => node.type === "button");
  assert.equal(textOf(button), "Download CSV");
  assert.equal(button.props.disabled, false);
  assert.equal(typeof button.props.onClick, "function");
  assert.equal(idle.find((node) => node.props?.role === "status").props["aria-live"], "polite");

  const streaming = view({ kind: "idle" }, true).find((node) => node.type === "button");
  assert.equal(streaming.props.disabled, true);
  assert.equal(streaming.props.onClick, undefined);

  const saving = view({ kind: "saving" }).find((node) => node.type === "button");
  assert.equal(saving.props["aria-busy"], true);

  const saved = view({ kind: "saved", name: "scatter.csv" });
  assert.equal(textOf(saved.find((node) => node.props?.role === "status")), "Saved scatter.csv");

  const failed = view({ kind: "error", reason: "too_large" });
  assert.equal(textOf(failed.find((node) => node.props?.className === "lp-field-error")),
    "This file is larger than 1 MB, so it can't be saved.");
  assert.equal(textOf(failed.find((node) => node.props?.role === "status")),
    "This file is larger than 1 MB, so it can't be saved.");
  assert.equal(textOf(view({ kind: "error", reason: "save_failed" }, false, true)
    .find((node) => node.props?.className === "lp-field-error")), "文件没有保存成功，请重试。");
});

test("the registry draws LPDownload_Default with the download renderer", () => {
  const state = applyMessages(createEmptyA2uiState(), [{ version: "v1.0", createSurface: {
    surfaceId: "ans_d", catalogId: "https://littlepress.ai/catalogs/base",
    components: [{ id: "root", component: "LPStack_Default", axis: "vertical", children: ["b1"] }, COMPONENT],
    dataModel: { data: { points: POINTS }, runtimeState: { answerState: "done" } } } }]);
  assert.equal(rendererRegistry.LPDownload_Default, renderDownload);
  assert.equal(rendererRegistry["lp.download"], renderDownload);
  const node = renderDownload(state.components.b1, { state, binding: { dataModel: state.dataModel, itemPointer: null } });
  assert.equal(node.props.component.id, "b1");
});
