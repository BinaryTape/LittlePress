/**
 * Display text for field and calculation failures.
 *
 * The rules themselves stay language-neutral: `validateFieldValue` and the calculation
 * runtime return stable error codes with an English message, and the shared renderer case
 * table asserts those codes. Only the text shown to a person is translated here, and only
 * for the integer profile this feature introduced; other built-in prompts keep their
 * English text until the client-wide prompt language is decided separately.
 */
/** The shape both the shared rules and the renderer's own checks return. */
export type FieldMessageInput = { errorCode: string; message: string };

type Copy = {
  invalidInteger: string;
  range: (minimum?: number, maximum?: number) => string;
  step: (step: number, minimum: number) => string;
  fieldPrefix: (label: string, message: string) => string;
  unavailable: string;
  unavailableLong: string;
  showPassword: string;
  hidePassword: string;
};

const copy: Record<"zh" | "en", Copy> = {
  zh: {
    invalidInteger: "请输入整数，不要有空格、小数点或指数写法。",
    range: (minimum, maximum) => minimum !== undefined && maximum !== undefined
      ? `请输入 ${minimum} 到 ${maximum} 之间的整数。`
      : minimum !== undefined ? `请输入不小于 ${minimum} 的整数。` : `请输入不大于 ${maximum} 的整数。`,
    step: (step, minimum) => `请输入从 ${minimum} 开始、步长为 ${step} 的整数。`,
    fieldPrefix: (label, message) => `${label}：${message}`,
    unavailable: "不可用",
    unavailableLong: "金额暂不可用。请修改标红的输入。",
    showPassword: "显示密码",
    hidePassword: "隐藏密码",
  },
  en: {
    invalidInteger: "Enter a whole number without spaces, decimals or an exponent.",
    range: (minimum, maximum) => minimum !== undefined && maximum !== undefined
      ? `Enter a whole number from ${minimum} to ${maximum}.`
      : minimum !== undefined ? `Enter a whole number of at least ${minimum}.` : `Enter a whole number of at most ${maximum}.`,
    step: (step, minimum) => `Enter a whole number in steps of ${step}, starting at ${minimum}.`,
    fieldPrefix: (label, message) => `${label}: ${message}`,
    unavailable: "unavailable",
    unavailableLong: "Amounts are unavailable. Fix the highlighted input.",
    showPassword: "Show password",
    hidePassword: "Hide password",
  },
};

/**
 * The surface language. Compiled artifacts carry `language`; imported or fixture artifacts
 * carry `locale`, so both keys are read.
 */
export function surfaceLanguage(hints: Record<string, unknown> | undefined): string | undefined {
  const value = hints?.locale ?? hints?.language;
  return typeof value === "string" && value !== "" ? value : undefined;
}

export function isChineseLanguage(locale: unknown): boolean {
  return typeof locale === "string" && locale.toLowerCase().startsWith("zh");
}

/** The copy table for a surface locale. Only Chinese is translated; anything else is English. */
export function fieldCopy(locale: unknown): Copy {
  return isChineseLanguage(locale) ? copy.zh : copy.en;
}

function integerBounds(props: Record<string, unknown>): { minimum?: number; maximum?: number; step: number } {
  // Wire values are decimal strings; the rule converts them the same way.
  const number = (value: unknown): number | undefined => {
    if (value === undefined) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
  };
  const step = number(props.step);
  return {
    minimum: number(props.min),
    maximum: number(props.max),
    step: step !== undefined && step > 0 ? step : 1,
  };
}

/**
 * Shown text for one failed field check. Only the integer profile has localised copy; other
 * codes keep the English message from the rule.
 */
export function fieldErrorMessage(
  error: FieldMessageInput,
  props: Record<string, unknown>,
  locale: unknown,
): string {
  const text = fieldCopy(locale);
  const bounds = integerBounds(props);
  switch (error.errorCode) {
    case "invalid_integer":
      return text.invalidInteger;
    case "integer_range":
      return text.range(bounds.minimum, bounds.maximum);
    case "integer_step":
      return text.step(bounds.step, bounds.minimum ?? 0);
    default:
      return error.message;
  }
}

/** One phrase for "these amounts cannot be calculated", shared so a live region says it once. */
export function amountsUnavailable(locale: unknown): string {
  return fieldCopy(locale).unavailableLong;
}

export function fieldMessageWithLabel(label: string | null, message: string, locale: unknown): string {
  return label ? fieldCopy(locale).fieldPrefix(label, message) : message;
}
