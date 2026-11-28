import { inputBoundError, sliderValueIsValid, type InputBoundError } from "./controlState.ts";
import {
  inputValidationMessage,
  isDecimalNumber,
  isInputValidationProfile,
  isIsoDate,
  isIsoTime,
  validateInputValue,
  type InputValidationErrorCode,
} from "./inputValidation.ts";

/**
 * Local checks every Foundation renderer runs on a form control.
 *
 * Web runs them as the user types; Compose and SwiftUI run the same rules when a form is
 * submitted and keep them live afterwards. `contracts/fixtures/renderer/field-validation.json`
 * is the shared case table all three renderers assert, so a rule changes in all of them or
 * in none. The Host-supplied `error` prop is display-only and never changes this result, and
 * a disabled control is never checked, matching HTML constraint validation.
 */
export type FieldValidationComponent =
  | "lp.input-field"
  | "lp.select"
  | "lp.checkbox"
  | "lp.choice-group"
  | "lp.slider";

export type FieldValidationErrorCode =
  | InputValidationErrorCode
  | InputBoundError
  | "invalid_slider_value"
  | "integer_range"
  | "integer_step";

export type FieldValidationError = {
  errorCode: FieldValidationErrorCode;
  message: string;
};

const boundedInputTypes = new Set(["date", "time", "datetime-local"]);

function error(errorCode: FieldValidationErrorCode, message: string): FieldValidationError {
  return { errorCode, message };
}

function inputTypeError(value: string, inputType: string): InputValidationErrorCode | null {
  if (inputType === "date") return isIsoDate(value) ? null : "invalid_iso_date";
  if (inputType === "time") return isIsoTime(value) ? null : "invalid_time";
  if (inputType === "datetime-local") {
    const separator = value.indexOf("T");
    const valid = separator > 0 && isIsoDate(value.slice(0, separator)) && isIsoTime(value.slice(separator + 1));
    return valid ? null : "invalid_datetime";
  }
  if (inputType === "number") return isDecimalNumber(value) ? null : "invalid_number";
  return null;
}

export function inputBoundMessage(bound: InputBoundError, min?: string, max?: string): string {
  return bound === "below_min"
    ? `Choose a value on or after ${min ?? "the minimum"}.`
    : `Choose a value on or before ${max ?? "the maximum"}.`;
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function validateInputField(props: Record<string, unknown>, value: unknown): FieldValidationError | null {
  const text = typeof value === "string"
    ? value
    : typeof value === "number" && Number.isFinite(value) ? String(value) : "";
  const trimmed = text.trim();
  const required = props.required === true;
  if (trimmed.length === 0) return required ? error("required", inputValidationMessage("required")) : null;

  const profile = isInputValidationProfile(props.validation) ? props.validation : "none";
  const profileResult = validateInputValue(profile === "integer" ? text : trimmed, { profile });
  if (profileResult.errorCode) return error(profileResult.errorCode, inputValidationMessage(profileResult.errorCode));
  if (profile === "integer") {
    const current = Number(text);
    const minimum = props.min === undefined ? undefined : Number(props.min);
    const maximum = props.max === undefined ? undefined : Number(props.max);
    const declaredStep = props.step === undefined ? 1 : Number(props.step);
    const step = Number.isSafeInteger(declaredStep) && declaredStep > 0 ? declaredStep : 1;
    if ((minimum !== undefined && (!Number.isSafeInteger(minimum) || current < minimum))
      || (maximum !== undefined && (!Number.isSafeInteger(maximum) || current > maximum))) {
      return error("integer_range", minimum !== undefined && maximum !== undefined
        ? `Enter a whole number from ${minimum} to ${maximum}.`
        : minimum !== undefined ? `Enter a whole number of at least ${minimum}.` : `Enter a whole number of at most ${maximum}.`);
    }
    if ((BigInt(current) - BigInt(minimum ?? 0)) % BigInt(step) !== 0n) {
      return error("integer_step", `Enter a whole number in steps of ${step}, starting at ${minimum ?? 0}.`);
    }
  }

  const inputType = typeof props.inputType === "string" ? props.inputType : "text";
  const typeError = inputTypeError(trimmed, inputType);
  if (typeError) return error(typeError, inputValidationMessage(typeError));

  if (!boundedInputTypes.has(inputType)) return null;
  const min = typeof props.min === "string" ? props.min : undefined;
  const max = typeof props.max === "string" ? props.max : undefined;
  const bound = inputBoundError(trimmed, inputType, min, max);
  return bound ? error(bound, inputBoundMessage(bound, min, max)) : null;
}

export function validateFieldValue(
  component: FieldValidationComponent,
  props: Record<string, unknown>,
  value: unknown,
): FieldValidationError | null {
  if (props.disabled === true) return null;
  const required = props.required === true;
  switch (component) {
    case "lp.input-field":
      return validateInputField(props, value);
    case "lp.select":
      return required && (typeof value !== "string" || value.length === 0)
        ? error("required", inputValidationMessage("required"))
        : null;
    case "lp.checkbox":
      return required && value !== true ? error("required", inputValidationMessage("required")) : null;
    case "lp.choice-group": {
      const missing = props.multiple === true
        ? !Array.isArray(value) || !value.some((entry) => typeof entry === "string")
        : typeof value !== "string" || value.length === 0;
      return required && missing ? error("required", "Choose at least one option.") : null;
    }
    case "lp.slider": {
      const min = finiteNumber(props.min, 0);
      const max = finiteNumber(props.max, 100);
      const step = finiteNumber(props.step, 1);
      // A slider with no value starts at `min`, so an absent value is not an error.
      const current = finiteNumber(value, min);
      return sliderValueIsValid(current, min, max, step)
        ? null
        : error("invalid_slider_value", "Choose a value within the allowed range.");
    }
  }
}
