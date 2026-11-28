/**
 * Where a question sent alone got its material. The Playground lets a reader send only a
 * question; Cloud then asks the model first, which answers from its own knowledge or, when the
 * question needs figures it cannot know, writes clearly illustrative sample data. Report and
 * Widget show the same note for it.
 */
export type MaterialSource = "model_knowledge" | "sample_data";

type Translate = (english: string, chinese: string) => string;

export function isMaterialSource(value: unknown): value is MaterialSource {
  return value === "model_knowledge" || value === "sample_data";
}

export function materialSourceNote(source: MaterialSource, t: Translate): string {
  return source === "model_knowledge"
    ? t("Answered from the model's own knowledge only; it may not be up to date.", "仅使用模型知识回答，答案可能不是最新")
    : t("The data is illustrative sample data, not real data.", "数据为示例数据，仅作演示，并非真实数据");
}

/** A short name for where the material came from, for the run summary. */
export function materialSourceLabel(source: MaterialSource, t: Translate): string {
  return source === "model_knowledge" ? t("Model knowledge", "模型知识") : t("Sample data", "示例数据");
}

/** The same for one run or the columns of a comparison; null when no material came from the model. */
export function materialSourcesLabel(sources: readonly MaterialSource[], t: Translate): string | null {
  if (!sources.length) return null;
  return new Set(sources).size === 1 ? materialSourceLabel(sources[0]!, t) : t("Model knowledge or sample data", "模型知识或示例数据");
}

/** The quieter line under the source in the run summary; the same on Widget and Report. */
export function materialSourcesFactNote(sources: readonly MaterialSource[], t: Translate): string {
  return new Set(sources).size === 1 && sources[0] === "sample_data"
    ? t("Illustrative, not real data", "仅作演示，并非真实数据")
    : t("Only a question was sent", "只发送了问题");
}

/**
 * Whether a request's `data` carries anything, as the service decides it (`has_material` in
 * generation-core): null, {}, [] and blank text do not; 0 and false do.
 */
export function hasMaterial(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  if (typeof value === "string") return value.trim() !== "";
  return true;
}
