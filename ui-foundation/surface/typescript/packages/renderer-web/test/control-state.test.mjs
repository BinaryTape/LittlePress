import test from "node:test";
import assert from "node:assert/strict";

import {
  firstInvalidPanelIndex,
  formatSliderValue,
  formSubmitIsEnabled,
  inputBoundError,
  inputEntryHints,
  normalizeControlOptions,
  normalizeSliderMarks,
  selectVisibleSliderMarkLabels,
  sliderValueIsValid,
  toggleChoiceValue,
} from "../src/controls/controlState.ts";
import { resolveAction } from "../src/core/context.ts";

test("control options keep safe labels and explicit disabled state", () => {
  assert.deepEqual(normalizeControlOptions([
    { value: "standard", label: "Standard" },
    { value: "express", label: "Express", disabled: true },
    { value: "", label: "Missing value" },
    { value: "bad" },
    null,
  ]), [
    { value: "standard", label: "Standard", disabled: false },
    { value: "express", label: "Express", disabled: true },
  ]);
});

test("multiple choice updates retain typed arrays without mutating the previous value", () => {
  const original = ["email"];
  assert.deepEqual(toggleChoiceValue(original, "sms", true), ["email", "sms"]);
  assert.deepEqual(toggleChoiceValue(original, "email", false), []);
  assert.deepEqual(original, ["email"]);
});

test("slider validation covers bounds, finite values, and step alignment", () => {
  assert.equal(sliderValueIsValid(5, 0, 10, 0.5), true);
  assert.equal(sliderValueIsValid(5.25, 0, 10, 0.5), false);
  assert.equal(sliderValueIsValid(11, 0, 10, 1), false);
  assert.equal(sliderValueIsValid(Number.NaN, 0, 10, 1), false);
  assert.equal(sliderValueIsValid(0, 10, 10, 1), false);
});

test("slider marks sort, deduplicate, filter out-of-range values, and format matching readouts", () => {
  const marks = normalizeSliderMarks(
    [
      { value: 100, label: "100+" },
      { value: 1, label: "1 seat" },
      { value: 50, label: "50" },
      { value: 50 },
      { value: 0, label: "Too low" },
      { value: 250, label: "Too high" },
      { value: Number.NaN, label: "NaN" },
      null,
    ],
    1,
    100,
  );
  assert.deepEqual(marks, [
    { value: 1, label: "1 seat", ratio: 0 },
    { value: 50, label: "50", ratio: 49 / 99 },
    { value: 100, label: "100+", ratio: 1 },
  ]);
  assert.equal(formatSliderValue(1, marks), "1 seat");
  assert.equal(formatSliderValue(25, marks), "25");
  assert.equal(formatSliderValue(100, marks), "100+");
  assert.deepEqual(normalizeSliderMarks([{ value: 5 }], 10, 10), []);
});

test("slider mark labels show all when wide and collapse cleanly without overlap at 320px", () => {
  // Exact 5-label narrow-screen stress case: Starter, Small team, Growing team, Advanced team, Enterprise.
  const base = [
    { ratio: 0, width: 44 },
    { ratio: 0.25, width: 68 },
    { ratio: 0.5, width: 84 },
    { ratio: 0.75, width: 92 },
    { ratio: 1, width: 62 },
  ];
  const wide = selectVisibleSliderMarkLabels(
    base.map((m, i) => ({ ...m, active: i === 2 })),
    600,
    8,
    9,
  );
  assert.deepEqual([...wide.visible], [0, 1, 2, 3, 4]);

  // At 320px viewport (~272px track inside card padding), check every active stop has 0px overlap.
  const narrowWidth = 272;
  for (let activeIdx = 0; activeIdx < base.length; activeIdx += 1) {
    const result = selectVisibleSliderMarkLabels(
      base.map((m, i) => ({ ...m, active: i === activeIdx })),
      narrowWidth,
      8,
      9,
    );
    const ordered = [...result.visible].sort((a, b) => a - b);
    assert.ok(ordered.includes(0) && ordered.includes(4), `endpoints stay visible for active=${activeIdx}`);
    for (let j = 1; j < ordered.length; j += 1) {
      const prev = ordered[j - 1];
      const curr = ordered[j];
      const prevRight = result.lefts.get(prev) + base[prev].width;
      const currLeft = result.lefts.get(curr);
      assert.ok(prevRight + 8 <= currLeft, `expected >=8px gap between ${prev} and ${curr} at active=${activeIdx}`);
    }
    if (activeIdx === 2) {
      // Middle active mark ("Growing team") fits between endpoints at 272px.
      assert.deepEqual(ordered, [0, 2, 4]);
    }
  }

  // An oversized single mark label ("Enterprise with priority onboarding and 24/7 admin support", 352px > 248px)
  // must never overflow the track; when selected at 248px, under-track labels collapse to empty while top readout keeps it.
  const oversized = [
    { ratio: 0, width: 352, active: true },
    { ratio: 1, width: 62, active: false },
  ];
  const overflowNarrow = selectVisibleSliderMarkLabels(oversized, 248, 8, 9);
  assert.deepEqual([...overflowNarrow.visible], []);
  const overflowWide = selectVisibleSliderMarkLabels(oversized, 520, 8, 9);
  assert.deepEqual([...overflowWide.visible], [0, 1]);
});

test("date and time bounds compare their normalized native values", () => {
  assert.equal(inputBoundError("2026-09-10", "date", "2026-09-11"), "below_min");
  assert.equal(inputBoundError("18:30", "time", undefined, "17:00"), "above_max");
  assert.equal(inputBoundError("14:30", "time", "14:30:00", "14:30:00.000"), null);
  assert.equal(inputBoundError("2026-09-11T09:30", "datetime-local", "2026-09-11T09:00", "2026-09-11T10:00"), null);
  assert.equal(inputBoundError("12", "number", "20"), null);
});

test("nested tabs reveal only the panel containing the form's first invalid field", () => {
  const firstField = { id: "details-email" };
  const laterField = { id: "preferences-consent" };
  const panels = [
    { contains: (node) => node === firstField },
    { contains: (node) => node === laterField },
  ];

  assert.equal(firstInvalidPanelIndex(panels, firstField, firstField), 0);
  assert.equal(firstInvalidPanelIndex(panels, laterField, laterField), 1);
  assert.equal(firstInvalidPanelIndex(panels, laterField, firstField), null);
});

test("form submission resolves only its declared action bindings from latest data", () => {
  const context = {
    state: { surfaceId: "widget.form.test" },
    binding: {
      dataModel: { data: { email: "latest@example.com", undeclared: "private" } },
      itemPointer: null,
    },
    onAction() {},
    layout: "flow",
    depth: 0,
    ancestors: [],
  };
  const component = { id: "form", component: "LPForm_Default" };
  const resolved = resolveAction({
    event: {
      name: "profile.save",
      context: { email: { path: "/data/email" } },
    },
  }, component, context);

  assert.deepEqual(resolved?.payload, { email: "latest@example.com" });
  assert.equal("undeclared" in (resolved?.payload ?? {}), false);
});

// The same table is asserted in
// ui-foundation/android/sdk-renderer-compose/src/commonTest/.../StaticA2uiSurfaceTest.kt and
// ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/StaticControlValuesTests.swift.
// A renderer that greys the control out on an invalid form fails here first.
test("form submit stays pressable until the Host disables it", () => {
  const rows = [
    ["a valid form", { hasSubmitAction: true, disabled: false, pending: false, paused: false }, true],
    ["an invalid form", { hasSubmitAction: true, disabled: false, pending: false, paused: false }, true],
    ["the Host disabled the form", { hasSubmitAction: true, disabled: true, pending: false, paused: false }, false],
    ["no submit action", { hasSubmitAction: false, disabled: false, pending: false, paused: false }, false],
    ["a submission in flight", { hasSubmitAction: true, disabled: false, pending: true, paused: false }, false],
    // Web only: the native renderers keep no drafts across a refresh.
    ["a stale draft in the form", { hasSubmitAction: true, disabled: false, pending: false, paused: true }, false],
  ];
  for (const [label, state, expected] of rows) {
    assert.equal(formSubmitIsEnabled(state), expected, label);
  }
});

// The same classification is asserted in
// ui-foundation/android/sdk-renderer-compose/src/commonTest/.../StaticA2uiSurfaceTest.kt and
// ui-foundation/ios/LittlePressSDK/Tests/LittlePressSDKTests/StaticControlValuesTests.swift.
test("the keyboard follows what a field accepts before its input type", () => {
  const entry = (type, validation) => inputEntryHints(type, validation).entry;
  assert.equal(entry("text", "phone-sg"), "phone");
  assert.equal(entry("tel", "none"), "phone");
  assert.equal(entry("text", "email"), "email");
  assert.equal(entry("url", undefined), "url");
  assert.equal(entry("text", "number"), "number");
  assert.equal(entry("text", "iso-date"), "date");
  assert.equal(entry("time", "none"), "time");
  assert.equal(entry("datetime-local", "host"), "datetime");
  assert.equal(entry("textarea", "email"), "multiline");
  assert.equal(entry("text", "none"), "text");

  assert.deepEqual(inputEntryHints("text", "phone-sg"),
    { entry: "phone", inputMode: "tel", autoComplete: "tel", autoCapitalize: "none", spellCheck: false });
  assert.deepEqual(inputEntryHints("email", "email"),
    { entry: "email", inputMode: "email", autoComplete: "email", autoCapitalize: "none", spellCheck: false });
  assert.equal(inputEntryHints("url", "url").autoComplete, "url");
  // A native number input keeps its own keyboard; a text field validated as a number asks for one.
  assert.equal(inputEntryHints("number", "number").inputMode, undefined);
  assert.equal(inputEntryHints("text", "number").inputMode, "decimal");
  assert.equal(inputEntryHints("date", "iso-date").spellCheck, false);
  assert.deepEqual(inputEntryHints("text", "none"), { entry: "text" });
  assert.deepEqual(inputEntryHints("textarea", "none"), { entry: "multiline" });
  // A password stays a secret whatever it is checked as, and never fills a saved credential.
  assert.equal(entry("password", "email"), "password");
  assert.deepEqual(inputEntryHints("password", "none"),
    { entry: "password", autoComplete: "new-password", autoCapitalize: "none", spellCheck: false });
  assert.deepEqual(inputEntryHints("password", "integer"), inputEntryHints("password", "none"));
});
