import type { ReportDocument } from "@littlepress/playground-contracts/report-document";
import { hasMaterial, materialSourceLabel, materialSourceNote, materialSourcesFactNote, type MaterialSource } from "../materialNote.ts";
import type { ReportLoadFailure, ReportProblem } from "./reportLoader.ts";

type Translate = (english: string, chinese: string) => string;

/**
 * Where a report's material came from. A question sent alone is first answered from the model's
 * own knowledge, or given clearly illustrative sample data, and Cloud names that as the report's
 * one source: `model-knowledge`, or `sample-data` with `mock: true` (`MaterialSource` in
 * `materialNote.ts`, shared with Widget). Otherwise the request carried the material (an answer or
 * data), or, while a question sent alone is still being written and the draft names no source
 * yet, it is not known which of the two the model supplies.
 */
export type ReportMaterialSource = MaterialSource | "provided" | "question_only";

function modelMaterial(document: Pick<ReportDocument, "sources">): MaterialSource | null {
  const [only, ...rest] = document.sources ?? [];
  if (!only || rest.length) return null;
  if (only.id === "model-knowledge" && !only.mock) return "model_knowledge";
  if (only.id === "sample-data" && only.mock) return "sample_data";
  return null;
}

export function materialSource(document: Pick<ReportDocument, "sources">, request: Record<string, unknown>): ReportMaterialSource {
  const fromModel = modelMaterial(document);
  if (fromModel) return fromModel;
  const answered = typeof request.answer === "string" && request.answer.trim() !== "";
  return answered || hasMaterial(request.data) ? "provided" : "question_only";
}

/** The material source in a few words, and a note under it, for the strip above the report. */
export function materialSourceText(source: ReportMaterialSource, t: Translate): { value: string; note: string } {
  switch (source) {
    case "provided":
      return { value: t("Provided materials", "提供的材料"), note: t("Answer or data in the request", "请求里带的答案或数据") };
    case "model_knowledge":
    case "sample_data":
      return { value: materialSourceLabel(source, t), note: materialSourcesFactNote([source], t) };
    case "question_only":
      return { value: t("Question only", "只有问题"), note: t("The model supplies the material", "材料由模型补充") };
  }
}

/**
 * The note shown under the title when the model, not the request, supplied the material
 * (see `ReportMaterialSource`). Any other report has no note.
 */
export function materialNoteText(document: Pick<ReportDocument, "sources">, t: Translate): string | null {
  const fromModel = modelMaterial(document);
  return fromModel ? materialSourceNote(fromModel, t) : null;
}

/** One sentence that says what went wrong and what to do next. */
export function failureSummary(failure: ReportLoadFailure, t: Translate): string {
  switch (failure.kind) {
    case "list_unreachable":
      return failure.status
        ? t(`Could not read the preset list presets/report/catalog.json (HTTP ${failure.status}).`, `读不到预设列表 presets/report/catalog.json（HTTP ${failure.status}）。`)
        : t("Could not read the preset list presets/report/catalog.json. Check that the Playground web server is running.", "读不到预设列表 presets/report/catalog.json。请确认 Playground 前端服务正在运行。");
    case "list_invalid":
      return t("The preset list presets/report/catalog.json is not in the expected format. Rebuild it with bake_report_presets.py.", "预设列表 presets/report/catalog.json 的格式不对。请用 bake_report_presets.py 重新生成。");
    case "unknown_sample":
      return t(`There is no preset called “${failure.id}”. Choose one from the list.`, `没有名为“${failure.id}”的预设。请从列表里选一个。`);
    case "no_result":
      return t(`The preset “${failure.id}” has no saved result yet. Generate makes one from its input.`, `预设“${failure.id}”还没有保存的结果。点“生成”可以用它的输入生成一份。`);
    case "not_json":
      return t(`${failure.path} is not valid JSON.`, `${failure.path} 不是有效的 JSON。`);
    case "invalid":
      return t(`${failure.path} does not pass the report checks:`, `${failure.path} 没有通过报告检查：`);
    case "body_unreadable":
      return t(`The renderer could not read the body of ${failure.path}.`, `渲染器读不了 ${failure.path} 的正文。`);
  }
}

/** One line per problem; field paths stay as they are in the file. */
export function problemText(problem: ReportProblem, t: Translate): string {
  const at = problem.path;
  const value = problem.value ?? "";
  switch (problem.code) {
    case "missing":
      return t(`${at} is missing or has the wrong type.`, `${at} 缺失或类型不对。`);
    case "unsupported_version":
      return t(`format_version is “${value}”; this page reads version 0.`, `format_version 是“${value}”，这个页面只读第 0 版。`);
    case "duplicate":
      return t(`${at} has “${value}” more than once.`, `${at} 里“${value}”出现了不止一次。`);
    case "other_surface":
      return t(`${at} points at surface “${value}”, not this report's body.`, `${at} 指向 surface“${value}”，不是这份报告的正文。`);
    case "target_missing":
      return t(`${at}: the body has no component “${value}”.`, `${at}：正文里没有组件“${value}”。`);
    case "target_not_heading":
      return t(`${at}: “${value}” is not a section heading with fixed text.`, `${at}：“${value}”不是文字固定的章节标题。`);
    case "target_repeated":
      return t(`${at}: “${value}” is inside a repeated row, so it appears more than once.`, `${at}：“${value}”在重复的行里，会出现不止一次。`);
    case "target_text_differs":
      return t(`${at} differs from its heading text “${value}”.`, `${at} 和对应标题的文字“${value}”不一致。`);
    case "target_out_of_order":
      return t(`${at} is not in the order the body shows the sections.`, `${at} 的顺序和正文里章节的顺序不一致。`);
    case "title_repeated":
      return t(`${at} repeats the report title; the page already shows it once.`, `${at} 重复了报告标题；页面已经显示过一次。`);
  }
}
