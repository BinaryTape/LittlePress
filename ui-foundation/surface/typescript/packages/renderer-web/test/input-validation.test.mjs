import test from "node:test";
import assert from "node:assert/strict";

import {
  inputValidationMessage,
  isInputValidationProfile,
  validateInputValue,
} from "../src/controls/inputValidation.ts";

test("empty input is optional unless the field is required", () => {
  assert.deepEqual(validateInputValue("", { profile: "email" }), {
    valid: true,
    errorCode: null,
  });
  assert.deepEqual(validateInputValue("  ", { profile: "none", required: true }), {
    valid: false,
    errorCode: "required",
  });
});

test("built-in profiles accept representative common formats", () => {
  const validCases = [
    ["mina@example.com", "email"],
    ["https://littlepress.dev/path", "url"],
    ["+65 9123 4567", "phone-e164"],
    ["9123 4567", "phone-sg"],
    ["+86 13800138000", "phone-cn"],
    ["+1 (415) 555-0123", "phone-us"],
    ["+44 20 7946 0958", "phone-gb"],
    ["2026-09-02", "iso-date"],
    ["-12.75", "number"],
  ];

  for (const [value, profile] of validCases) {
    assert.equal(validateInputValue(value, { profile }).valid, true, `${profile} rejected ${value}`);
  }
});

test("built-in profiles reject malformed values with stable error codes", () => {
  const invalidCases = [
    ["mina@localhost", "email", "invalid_email"],
    ["javascript:alert(1)", "url", "invalid_url"],
    ["65 9123 4567", "phone-e164", "invalid_phone_e164"],
    ["5123 4567", "phone-sg", "invalid_phone_sg"],
    ["12800138000", "phone-cn", "invalid_phone_cn"],
    ["11555550123", "phone-us", "invalid_phone_us"],
    ["+44 123", "phone-gb", "invalid_phone_gb"],
    ["2026-02-30", "iso-date", "invalid_iso_date"],
    ["twelve", "number", "invalid_number"],
  ];

  for (const [value, profile, errorCode] of invalidCases) {
    assert.deepEqual(validateInputValue(value, { profile }), {
      valid: false,
      errorCode,
    });
    assert.ok(inputValidationMessage(errorCode).length > 0);
  }
});

test("host validation never executes remote validation logic", () => {
  assert.equal(isInputValidationProfile("host"), true);
  assert.deepEqual(validateInputValue("any host-owned value", { profile: "host" }), {
    valid: true,
    errorCode: null,
  });
  assert.equal(isInputValidationProfile("remote-regex"), false);
});
