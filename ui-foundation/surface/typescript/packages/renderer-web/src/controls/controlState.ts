import { isRecord } from "../core/messages.ts";

export type ControlOption = { value: string; label: string; disabled: boolean };
export type SliderMark = { value: number; label?: string; ratio: number };
export type BoundedInputType = "date" | "time" | "datetime-local";
export type InputBoundError = "below_min" | "above_max";
const dateInputBound = /^([0-9]{4})-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/u;
const timeInputBound = /^((?:[01][0-9]|2[0-3])):([0-5][0-9])(?::([0-5][0-9])(?:\.([0-9]{1,3}))?)?$/u;

function normalizeTimeInputBound(value: string): string | undefined {
  const match = timeInputBound.exec(value);
  if (!match) return undefined;
  return `${match[1]}:${match[2]}:${match[3] ?? "00"}.${(match[4] ?? "").padEnd(3, "0")}`;
}

function normalizeInputBound(value: string, inputType: string): string | undefined {
  if (inputType === "date") return dateInputBound.test(value) ? value : undefined;
  if (inputType === "time") return normalizeTimeInputBound(value);
  if (inputType === "datetime-local") {
    const separator = value.indexOf("T");
    const date = value.slice(0, separator);
    const time = normalizeTimeInputBound(value.slice(separator + 1));
    return separator > 0 && dateInputBound.test(date) && time ? `${date}T${time}` : undefined;
  }
  return undefined;
}

/** Keep malformed remote options out of native controls; validation rejects them earlier. */
export function normalizeControlOptions(value: unknown): ControlOption[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isRecord(entry) || typeof entry.value !== "string" || typeof entry.label !== "string") return [];
    if (entry.value.length === 0 || entry.label.length === 0) return [];
    return [{ value: entry.value, label: entry.label, disabled: entry.disabled === true }];
  });
}

export function toggleChoiceValue(current: readonly string[], value: string, checked: boolean): string[] {
  if (checked) return current.includes(value) ? [...current] : [...current, value];
  return current.filter((entry) => entry !== value);
}

export function sliderValueIsValid(value: number, min: number, max: number, step: number): boolean {
  if (![value, min, max, step].every(Number.isFinite) || min >= max || step <= 0) return false;
  if (value < min || value > max) return false;
  const steps = (value - min) / step;
  return Math.abs(steps - Math.round(steps)) <= 1e-9;
}

/** Normalize optional slider marks into sorted, deduplicated entries within [min, max]. */
export function normalizeSliderMarks(raw: unknown, min: number, max: number): SliderMark[] {
  if (!Array.isArray(raw) || !Number.isFinite(min) || !Number.isFinite(max) || max <= min) return [];
  const span = max - min;
  const parsed: SliderMark[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.value !== "number" || !Number.isFinite(entry.value)) continue;
    if (entry.value < min || entry.value > max) continue;
    const label = typeof entry.label === "string" && entry.label.trim().length > 0 ? entry.label : undefined;
    parsed.push({
      value: entry.value,
      ...(label !== undefined ? { label } : {}),
      ratio: Math.min(1, Math.max(0, (entry.value - min) / span)),
    });
  }
  parsed.sort((a, b) => a.value - b.value);
  const deduped: SliderMark[] = [];
  for (const mark of parsed) {
    const prev = deduped[deduped.length - 1];
    if (prev && Math.abs(prev.value - mark.value) <= 1e-9) {
      if (!prev.label && mark.label) deduped[deduped.length - 1] = mark;
      continue;
    }
    deduped.push(mark);
  }
  return deduped;
}

/** Format the slider's live value readout: prefer an exact matching mark's label when present. */
export function formatSliderValue(value: number, marks: readonly SliderMark[]): string {
  const match = marks.find((mark) => Math.abs(mark.value - value) <= 1e-9 && typeof mark.label === "string");
  return match?.label ?? String(value);
}

export type SliderMarkLabelMetric = {
  ratio: number;
  width: number;
  active: boolean;
};

export type SliderMarkLabelPlacement = {
  visible: ReadonlySet<number>;
  lefts: ReadonlyMap<number, number>;
};

/**
 * Choose which slider mark labels fit below the track with zero horizontal overlap.
 *
 * When all labeled marks fit with at least `gap` spacing, every label is kept.
 * When space is tight (e.g., 320px viewports with multi-word labels), every tick mark
 * still renders along the track, while labels narrow to the first mark, the last mark,
 * and the active mark (dropping the active mark under the track only if it would still
 * collide with an endpoint — the live readout above the track already announces it).
 */
export function selectVisibleSliderMarkLabels(
  marks: readonly SliderMarkLabelMetric[],
  containerWidth: number,
  gap = 8,
  inset = 0,
): SliderMarkLabelPlacement {
  const labeled = marks
    .map((mark, index) => ({ ...mark, index }))
    .filter((mark) => mark.width > 0);
  if (labeled.length === 0) return { visible: new Set(), lefts: new Map() };
  if (!(containerWidth > 0)) {
    return { visible: new Set(labeled.map((mark) => mark.index)), lefts: new Map() };
  }

  const effectiveInset = Math.max(0, Math.min(inset, containerWidth / 2));
  const trackWidth = Math.max(0, containerWidth - effectiveInset * 2);
  const spanOf = (mark: SliderMarkLabelMetric): { left: number; right: number } => {
    let rawLeft: number;
    if (mark.ratio <= 0.01) rawLeft = 0;
    else if (mark.ratio >= 0.99) rawLeft = containerWidth - mark.width;
    else rawLeft = effectiveInset + trackWidth * mark.ratio - mark.width / 2;
    const left = Math.max(0, Math.min(rawLeft, Math.max(0, containerWidth - mark.width)));
    return { left, right: left + mark.width };
  };

  const spans = new Map<number, { left: number; right: number }>();
  for (const mark of labeled) spans.set(mark.index, spanOf(mark));

  const fits = (indices: readonly number[]): boolean => {
    for (const index of indices) {
      if (marks[index]!.width > containerWidth) return false;
    }
    for (let i = 1; i < indices.length; i += 1) {
      const prev = spans.get(indices[i - 1]!)!;
      const curr = spans.get(indices[i]!)!;
      if (prev.right + gap > curr.left) return false;
    }
    return true;
  };

  const build = (indices: readonly number[]): SliderMarkLabelPlacement => {
    const visible = new Set(indices);
    const lefts = new Map<number, number>();
    for (const index of indices) lefts.set(index, spans.get(index)!.left);
    return { visible, lefts };
  };

  const allIndices = labeled.map((mark) => mark.index);
  if (fits(allIndices)) return build(allIndices);

  const first = labeled[0]!.index;
  const last = labeled[labeled.length - 1]!.index;
  const active = labeled.find((mark) => mark.active)?.index;

  const candidates: number[] = [first];
  if (active !== undefined && active !== first && active !== last) candidates.push(active);
  if (last !== first) candidates.push(last);
  if (fits(candidates)) return build(candidates);

  const endpoints = last !== first ? [first, last] : [first];
  if (fits(endpoints)) return build(endpoints);

  if (active !== undefined && fits([active])) return build([active]);
  if (fits([first])) return build([first]);
  return { visible: new Set(), lefts: new Map() };
}

export function inputBoundError(
  value: string,
  inputType: string,
  min?: string,
  max?: string,
): InputBoundError | null {
  if (value.length === 0 || !["date", "time", "datetime-local"].includes(inputType)) return null;
  const normalized = normalizeInputBound(value, inputType);
  if (normalized === undefined) return null;
  if (min && normalized < normalizeInputBound(min, inputType)!) return "below_min";
  if (max && normalized > normalizeInputBound(max, inputType)!) return "above_max";
  return null;
}

export function firstInvalidPanelIndex<T>(
  panels: readonly ({ contains(node: T): boolean } | null)[],
  invalidTarget: T,
  firstInvalid: T | null,
): number | null {
  if (firstInvalid !== invalidTarget) return null;
  const index = panels.findIndex((panel) => panel?.contains(invalidTarget) === true);
  return index >= 0 ? index : null;
}

/**
 * Whether a form's submit control is pressable.
 *
 * Validity is deliberately not part of this: a form with an empty required field keeps
 * its submit control, and pressing it raises no Host action and moves focus to the first
 * field that failed. Only the Host's own `disabled`, a missing submit action, or a
 * submission already in flight take the control away. The Compose and SwiftUI renderers
 * apply the same rule (`formSubmitIsEnabled` / `staticFormSubmitIsEnabled`), so one
 * bundle offers the same affordance on every platform.
 *
 * `paused` is Web only: a field in the form holds a stale draft, an edit a refresh made
 * impossible, such as a choice the Host has since removed. The native renderers keep no
 * drafts across a refresh, so they never pause.
 */
export function formSubmitIsEnabled(state: {
  hasSubmitAction: boolean;
  disabled: boolean;
  pending: boolean;
  paused: boolean;
}): boolean {
  return state.hasSubmitAction && !state.disabled && !state.pending && !state.paused;
}

export type InputEntry = "text" | "multiline" | "password" | "email" | "url" | "phone" | "number" | "date" | "time" | "datetime";

export type InputEntryHints = {
  entry: InputEntry;
  inputMode?: "email" | "url" | "tel" | "decimal" | "numeric";
  autoComplete?: "email" | "url" | "tel" | "new-password";
  autoCapitalize?: "none";
  spellCheck?: false;
};

/**
 * What a user types into an `lp.input-field`, and the keyboard hints that follow from it.
 *
 * `validation` wins over `inputType` because it is what the field accepts: a `text` field
 * validated as `phone-sg` still wants the phone keypad, so it gets `inputmode="tel"`.
 * Where the native `type` already picks the keyboard (`number`, `date`, `time`), no
 * `inputmode` overrides it; iOS's decimal pad, for one, has no minus sign. Structured
 * values turn off spellcheck and capitalisation, and addresses and phone numbers name
 * their autofill token. A password is a secret whatever its `validation`: nothing corrects
 * or capitalises it, and `new-password` keeps the browser from filling a saved credential
 * into an answer's form. Compose and SwiftUI classify the same way (`staticInputEntry`).
 */
export function inputEntryHints(inputType: string, validation: unknown): InputEntryHints {
  const entry = inputEntry(inputType, validation);
  const structured = { autoCapitalize: "none", spellCheck: false } as const;
  if (validation === "integer" && entry !== "password") return { entry: "number", inputMode: "numeric", ...structured };
  switch (entry) {
    case "password":
      return { entry, autoComplete: "new-password", ...structured };
    case "email":
      return { entry, inputMode: "email", autoComplete: "email", ...structured };
    case "url":
      return { entry, inputMode: "url", autoComplete: "url", ...structured };
    case "phone":
      return { entry, inputMode: "tel", autoComplete: "tel", ...structured };
    case "number":
      return inputType === "number" ? { entry, ...structured } : { entry, inputMode: "decimal", ...structured };
    case "date":
    case "time":
    case "datetime":
      return { entry, ...structured };
    default:
      return { entry };
  }
}

function inputEntry(inputType: string, validation: unknown): InputEntry {
  if (inputType === "textarea") return "multiline";
  if (inputType === "password") return "password";
  if (validation === "email") return "email";
  if (validation === "url") return "url";
  if (typeof validation === "string" && validation.startsWith("phone-")) return "phone";
  if (validation === "number") return "number";
  if (validation === "iso-date") return "date";
  switch (inputType) {
    case "email": return "email";
    case "url": return "url";
    case "tel": return "phone";
    case "number": return "number";
    case "date": return "date";
    case "time": return "time";
    case "datetime-local": return "datetime";
    default: return "text";
  }
}
