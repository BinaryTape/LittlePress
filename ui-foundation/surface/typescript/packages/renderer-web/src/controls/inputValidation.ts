export const inputValidationProfiles = [
  "none",
  "email",
  "url",
  "phone-e164",
  "phone-sg",
  "phone-cn",
  "phone-us",
  "phone-gb",
  "iso-date",
  "number",
  "integer",
  "host",
] as const;

export type InputValidationProfile = (typeof inputValidationProfiles)[number];

export type InputValidationErrorCode =
  | "required"
  | "invalid_email"
  | "invalid_url"
  | "invalid_phone_e164"
  | "invalid_phone_sg"
  | "invalid_phone_cn"
  | "invalid_phone_us"
  | "invalid_phone_gb"
  | "invalid_iso_date"
  | "invalid_time"
  | "invalid_datetime"
  | "invalid_number"
  | "invalid_integer";

export type InputValidationResult = {
  valid: boolean;
  errorCode: InputValidationErrorCode | null;
};

export function isInputValidationProfile(value: unknown): value is InputValidationProfile {
  return typeof value === "string" && inputValidationProfiles.includes(value as InputValidationProfile);
}

function result(errorCode: InputValidationErrorCode | null): InputValidationResult {
  return { valid: errorCode === null, errorCode };
}

function compactPhone(value: string): string | null {
  const compact = value.trim().replace(/[\s().-]/g, "");
  return /^\+?\d+$/.test(compact) ? compact : null;
}

/**
 * Calendar arithmetic rather than `Date.UTC`, which maps years 0-99 onto 1900-1999.
 * The Compose and SwiftUI renderers implement the same rule; the shared cases live in
 * `contracts/fixtures/renderer/field-validation.json`.
 */
export function isIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12) return false;
  const leap = year % 400 === 0 || (year % 4 === 0 && year % 100 !== 0);
  const daysInMonth = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
  return day >= 1 && day <= daysInMonth;
}

/** `HH:MM`, `HH:MM:SS` or `HH:MM:SS.mmm`, the forms a native time input produces. */
export function isIsoTime(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?$/.test(value);
}

/**
 * A plain decimal number. `Number()` also accepts hex, binary and `Infinity`, which a
 * native renderer would have to copy parser by parser, so the rule is spelled out.
 */
export function isDecimalNumber(value: string): boolean {
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) && Number.isFinite(Number(value));
}

/**
 * An http(s) URL with a host and no whitespace. WHATWG `new URL()` also repairs input
 * (`http:example.com`, spaces in a path), which native URL parsers do not reproduce.
 */
export function isHttpUrl(value: string): boolean {
  return /^https?:\/\/[^\s/?#]+(?:[/?#]\S*)?$/i.test(value);
}

export function validateInputValue(
  value: string,
  options: { profile?: InputValidationProfile; required?: boolean } = {},
): InputValidationResult {
  const trimmed = value.trim();
  if (trimmed.length === 0) return result(options.required ? "required" : null);

  const profile = options.profile ?? "none";
  if (profile === "none" || profile === "host") return result(null);
  if (profile === "email") {
    return result(/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed) ? null : "invalid_email");
  }
  if (profile === "url") return result(isHttpUrl(trimmed) ? null : "invalid_url");
  if (profile === "iso-date") return result(isIsoDate(trimmed) ? null : "invalid_iso_date");
  if (profile === "integer") return result(isSafeIntegerText(value) ? null : "invalid_integer");
  if (profile === "number") return result(isDecimalNumber(trimmed) ? null : "invalid_number");

  const phone = compactPhone(trimmed);
  if (profile === "phone-e164") {
    return result(phone !== null && /^\+[1-9]\d{7,14}$/.test(phone) ? null : "invalid_phone_e164");
  }
  if (profile === "phone-sg") {
    const local = phone?.startsWith("+65") ? phone.slice(3) : phone?.length === 10 && phone.startsWith("65") ? phone.slice(2) : phone;
    return result(local !== null && /^[3689]\d{7}$/.test(local) ? null : "invalid_phone_sg");
  }
  if (profile === "phone-cn") {
    const local = phone?.startsWith("+86") ? phone.slice(3) : phone?.length === 13 && phone.startsWith("86") ? phone.slice(2) : phone;
    return result(local !== null && /^1[3-9]\d{9}$/.test(local) ? null : "invalid_phone_cn");
  }
  if (profile === "phone-us") {
    const local = phone?.startsWith("+1") ? phone.slice(2) : phone?.length === 11 && phone.startsWith("1") ? phone.slice(1) : phone;
    return result(local !== null && /^[2-9]\d{2}[2-9]\d{6}$/.test(local) ? null : "invalid_phone_us");
  }
  const validGb = phone !== null && (/^\+44\d{10}$/.test(phone) || /^0\d{10}$/.test(phone));
  return result(validGb ? null : "invalid_phone_gb");
}

/** Integer drafts keep their original text; conversion never accepts a partial parse. */
export function isSafeIntegerText(value: string): boolean {
  return value.length <= 512 && /^[+-]?[0-9]+$/.test(value) && Number.isSafeInteger(Number(value));
}

export function inputValidationMessage(errorCode: InputValidationErrorCode): string {
  const messages: Record<InputValidationErrorCode, string> = {
    required: "This field is required.",
    invalid_email: "Enter a valid email address.",
    invalid_url: "Enter a valid http or https URL.",
    invalid_phone_e164: "Enter a phone number with country code, such as +65 9123 4567.",
    invalid_phone_sg: "Enter a valid Singapore phone number.",
    invalid_phone_cn: "Enter a valid mainland China phone number.",
    invalid_phone_us: "Enter a valid US phone number.",
    invalid_phone_gb: "Enter a valid UK phone number.",
    invalid_iso_date: "Enter a valid date.",
    invalid_time: "Enter a valid time.",
    invalid_datetime: "Enter a valid date and time.",
    invalid_number: "Enter a valid number.",
    invalid_integer: "Enter a whole number without spaces, decimals or an exponent.",
  };
  return messages[errorCode];
}
