import type { FailureStep, GenerateFailure } from "./reportRunDisplay.ts";
import type { RequestProblem } from "./reportRequest.ts";

type Translate = (english: string, chinese: string) => string;

/** Where a run stopped, completing “Stopped at: …”. */
export function failureStepText(step: FailureStep, t: Translate): string {
  switch (step) {
    case "input":
      return t("reading the input", "读取输入");
    case "page":
      return t("the formal generation request", "正式生成请求");
  }
}

/** One or two sentences on why the run stopped and what to do next. */
export function generateFailureText(failure: GenerateFailure, t: Translate): string {
  switch (failure.kind) {
    case "input_invalid":
      return t("The pasted value is not one JSON object, so nothing was sent.", "粘贴内容不是一个 JSON 对象，所以没有发送。");
    case "question_empty":
      return t("Type a question first. Nothing was sent.", "请先输入一个问题。没有发送。");
    case "unexpected":
      return t(`The formal generation request failed: ${failure.message}`, `正式生成请求失败：${failure.message}`);
  }
}

/** A limit as the page writes it: 20000 becomes 20,000. */
const grouped = (value: string) => (/^\d+$/.test(value) ? Number(value).toLocaleString("en-US") : value);

/** One line per problem in a pasted request; field paths stay as they are in the text. */
export function requestProblemText(problem: RequestProblem, t: Translate): string {
  const at = problem.path;
  const value = problem.value ?? "";
  switch (problem.code) {
    case "not_json":
      return t(`This is not valid JSON: ${value}`, `这不是有效的 JSON：${value}`);
    case "not_object":
      return t("The request must be one JSON object.", "请求必须是一个 JSON 对象。");
    case "missing":
      return at === "$"
        ? t("Paste a ReportRequest first.", "请先粘贴一个 ReportRequest。")
        : t(`${at} is missing or has the wrong type.`, `${at} 缺失或类型不对。`);
    case "blank":
      return t(`${at} is empty or has only spaces. Write some text in it.`, `${at} 是空的或只有空格，请填上文字。`);
    case "not_boolean":
      return t(`${at} must be true or false, written without quotes.`, `${at} 必须是 true 或 false，不加引号。`);
    case "unknown_field":
      return t(`${at} is not a ReportRequest field.`, `${at} 不是 ReportRequest 的字段。`);
    case "too_long":
      return t(`${at} is longer than ${grouped(value)} characters.`, `${at} 超过 ${grouped(value)} 个字符。`);
    case "too_many":
      return t(`${at} has more than ${grouped(value)} items.`, `${at} 超过了 ${grouped(value)} 项。`);
    case "bad_name":
      return t(`${at} has characters a name cannot use.`, `${at} 含有名字里不能用的字符。`);
    case "duplicate":
      return t(`${at} has “${value}” more than once.`, `${at} 里“${value}”出现了不止一次。`);
    case "data_too_deep":
      return t(`data nests deeper than ${grouped(value)} levels.`, `data 的嵌套超过了 ${grouped(value)} 层。`);
    case "data_not_finite":
      // `at` is a JSON Pointer into data; the number itself is not repeated.
      return t(
        `${at} in data is a number beyond what JSON can hold (about ±1.8e308), so it would be sent as null. Write it as a string.`,
        `data 里 ${at} 这个数字超出了 JSON 能表示的范围（约 ±1.8e308），发送时会变成 null。请改成字符串。`,
      );
  }
}
