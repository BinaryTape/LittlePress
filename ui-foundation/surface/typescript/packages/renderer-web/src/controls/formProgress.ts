/**
 * One form's validation over its current values, read by everything that asks whether the form
 * is done: the required-field progress line, the submit button's muted state and description,
 * and the submit itself (a click or Enter). Values are read from the binding's data model, which
 * already holds the user's local drafts.
 *
 * A control counts when it is drawn and can be edited: one hidden by its own or an ancestor's
 * `visible` is not drawn, and a disabled one is never checked (as in HTML constraint
 * validation). Compose (`StaticFormProgress.kt`) and SwiftUI (`StaticFormProgress.swift`) count
 * the same way; `contracts/fixtures/renderer/form-progress.json` is the shared case table.
 */
import { readBindingPointer, resolveBoolean, resolveString, resolveValue, type BindingContext, type ValueFunction } from "../core/binding.ts";
import { legacyFoundationComponentAliases } from "../core/catalog.ts";
import { isChildTemplate, type A2uiComponent } from "../core/messages.ts";
import { readPointer } from "../core/pointer.ts";
import type { A2uiSurfaceState } from "../core/state.ts";
import { isChineseLanguage } from "./fieldMessages.ts";
import { renderedFieldKey, validateControlValue } from "./inputDrafts.ts";

const controls = new Set(["lp.input-field", "lp.select", "lp.checkbox", "lp.choice-group", "lp.slider"]);

export type FormFieldCheck = {
  componentId: string;
  /** The field's draft identity, the `data-a2ui-field` of its wrapper. */
  key: string;
  required: boolean;
  error: { errorCode: string; message: string } | null;
};

export type FormValidation = {
  /** Every counted control, in reading order. */
  fields: readonly FormFieldCheck[];
  /** Required controls that are counted (N). */
  requiredTotal: number;
  /** Of those, the ones whose value passes (X). */
  requiredDone: number;
  /** The first counted control, required or not, whose value fails: a submit stops on it. */
  firstInvalid: FormFieldCheck | null;
};

const canonical = (name: string): string => legacyFoundationComponentAliases[name] ?? name;

/**
 * Whether a control is marked and announced as required. A control its author disabled is
 * never checked or counted, so it is not required either; one held only for a while (the answer
 * streams, the Host disabled the form, a submit runs) keeps its mark, since it will be counted.
 */
export function requiredShown(component: A2uiComponent): boolean {
  return component.required === true && component.disabled !== true;
}

/** The value a control shows, read the way the control reads it. */
function controlValue(component: A2uiComponent, binding: BindingContext, functions?: Readonly<Record<string, ValueFunction>>): unknown {
  const path = component.valuePath as string;
  const bound = readPointer(binding.dataModel, path);
  switch (canonical(component.component)) {
    case "lp.input-field":
      return typeof bound === "string" || typeof bound === "number" ? String(bound) : "";
    case "lp.select":
      return typeof bound === "string" ? bound : "";
    case "lp.checkbox":
      return bound === true;
    case "lp.choice-group":
      return component.multiple === true
        ? Array.isArray(bound) ? bound.filter((entry): entry is string => typeof entry === "string") : []
        : typeof bound === "string" ? bound : "";
    default: {
      const min = resolveValue(component.min, binding, functions);
      return typeof bound === "number" && Number.isFinite(bound) ? bound : typeof min === "number" ? min : 0;
    }
  }
}

/**
 * Checks every counted control under `form` against its current value. `binding` is the form's
 * own binding (its row, inside a repeated template) over the drafted data model, and `itemId`
 * the form's row identity.
 */
export function validateForm(
  state: A2uiSurfaceState,
  form: A2uiComponent,
  binding: BindingContext,
  ancestors: readonly string[],
  itemId?: string,
  functions?: Readonly<Record<string, ValueFunction>>,
): FormValidation {
  const fields: FormFieldCheck[] = [];
  function visit(id: string, binding: BindingContext, itemId: string | undefined, path: readonly string[]): void {
    const component = state.components[id];
    if (!component || path.includes(id) || path.length >= 32) return;
    if (component.visible !== undefined && resolveBoolean(component.visible, binding, functions) === false) return;
    if (controls.has(canonical(component.component))) {
      const label = resolveString(component.label, binding, functions);
      const drawn = typeof component.valuePath === "string" && component.valuePath.startsWith("/data/") && Boolean(label);
      if (!drawn || component.disabled === true) return;
      const required = component.required === true && canonical(component.component) !== "lp.slider";
      const error = validateControlValue(component, binding, controlValue(component, binding, functions), functions, state.dataModel);
      fields.push({ componentId: id, key: renderedFieldKey(state, path, component, itemId), required, error });
      return;
    }
    const next = [...path, id];
    const children = component.children;
    if (Array.isArray(children)) {
      for (const child of children) if (typeof child === "string") visit(child, binding, itemId, next);
    } else if (isChildTemplate(children)) {
      const rows = resolveValue({ path: children.path }, binding, functions);
      const base = readBindingPointer({ path: children.path }, binding);
      const template = state.components[children.componentId];
      if (!Array.isArray(rows) || !base || !template) return;
      rows.forEach((_row, index) => {
        const rowBinding = { ...binding, itemPointer: `${base}/${index}` };
        const declared = resolveValue(template.itemId, rowBinding, functions);
        visit(children.componentId, rowBinding, typeof declared === "string" && declared.trim() ? declared : undefined, next);
      });
    }
  }
  const self = [...ancestors, form.id];
  if (Array.isArray(form.children)) {
    for (const child of form.children) if (typeof child === "string") visit(child, binding, itemId, self);
  }
  const required = fields.filter((field) => field.required);
  return {
    fields,
    requiredTotal: required.length,
    requiredDone: required.filter((field) => field.error === null).length,
    firstInvalid: fields.find((field) => field.error !== null) ?? null,
  };
}

/**
 * The submit button: `unavailable` is truly disabled (the answer streams, the Host disabled the
 * form, a submit is running or paused); `incomplete` is a working button drawn muted while
 * required fields are left; `ready` otherwise.
 */
export type FormSubmitState = "unavailable" | "incomplete" | "ready";

export function formSubmitState(available: boolean, validation: FormValidation): FormSubmitState {
  if (!available) return "unavailable";
  return validation.requiredDone < validation.requiredTotal ? "incomplete" : "ready";
}

export type FormProgressCopy = {
  /** Drawn above the controls: the count of required fields done. */
  shown: string;
  /** Read and announced instead of `shown`, which a screen reader would read as a fraction or date. */
  spoken: string;
};

/** The progress line, in the surface language (Chinese, else English). */
export function formProgressCopy(done: number, total: number, locale: unknown): FormProgressCopy {
  return isChineseLanguage(locale)
    ? { shown: `必填 ${done}/${total}`, spoken: `必填项已完成 ${done} 项，共 ${total} 项` }
    : { shown: `Required ${done}/${total}`, spoken: `${done} of ${total} required fields done` };
}

/** The submit button's description while required fields are missing. */
export function requiredFieldsLeftCopy(left: number, locale: unknown): string {
  if (isChineseLanguage(locale)) return `还有 ${left} 项必填`;
  return left === 1 ? "1 required field left" : `${left} required fields left`;
}
