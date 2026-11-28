/** Keep edited fields by declared identity when a refreshed data model changes paths. */
import type { CalculationFailure } from "./calculations.ts";
import { fieldErrorMessage, fieldMessageWithLabel, surfaceLanguage } from "./fieldMessages.ts";
import { readBindingPointer, resolveString, resolveValue, type BindingContext, type ValueFunction } from "../core/binding.ts";
import { isChildTemplate, type A2uiComponent } from "../core/messages.ts";
import { legacyFoundationComponentAliases } from "../core/catalog.ts";
import { normalizeControlOptions, toggleChoiceValue } from "./controlState.ts";
import { validateFieldValue, type FieldValidationComponent } from "./fieldValidation.ts";
import { readPointer, writePointer } from "../core/pointer.ts";
import type { A2uiSurfaceState } from "../core/state.ts";
import type { A2uiInputChange } from "../core/context.ts";

export type InputDraft = { key: string; change: A2uiInputChange; formKey: string | null };
type Field = { key: string; path: string; componentId: string; fieldId: string; itemId?: string; disabled: boolean; formKey: string | null; component: A2uiComponent; binding: BindingContext };
export type DraftConflict = { key: string; change: A2uiInputChange; formKey: string | null };
const forms = new Set(["lp.form", "LPForm_Default"]);
const identity = (scope: string, fieldId: string, itemId?: string): string => JSON.stringify([scope, fieldId, itemId ?? null]);
/** A form's identity: its component, and the row it repeats in. */
export const formKeyOf = (formId: string, itemId?: string): string => JSON.stringify([formId, itemId ?? null]);

/**
 * The draft identity of a rendered field: its declared `fieldId` within the nearest enclosing
 * form, and its row. It equals the key `reconcileInputDrafts` gives the field's conflict.
 */
export function renderedFieldKey(state: A2uiSurfaceState, ancestors: readonly string[], component: A2uiComponent, itemId?: string): string {
  let formId: string | undefined;
  for (const id of ancestors) if (forms.has(state.components[id]?.component ?? "")) formId = id;
  return identity(formId ?? component.id, typeof component.fieldId === "string" ? component.fieldId : component.id, itemId);
}

function fieldsIn(state: A2uiSurfaceState, functions?: Readonly<Record<string, ValueFunction>>): Field[] {
  const fields: Field[] = [];
  function walk(id: string, binding: BindingContext, itemId: string | undefined, formId: string | null, formKey: string | null, disabled: boolean, ancestors: string[]): void {
    const component: A2uiComponent | undefined = state.components[id];
    if (!component || ancestors.includes(id) || ancestors.length >= 32 || state.deleted) return;
    const fieldId = typeof component.fieldId === "string" ? component.fieldId : component.id;
    const scope = forms.has(component.component) ? component.id : formId;
    const scopeKey = forms.has(component.component) ? formKeyOf(component.id,itemId) : formKey;
    const unavailable = disabled || component.disabled === true;
    const path = typeof component.valuePath === "string" ? component.valuePath : null;
    if (path?.startsWith("/data/")) {
      fields.push({ key: identity(scope ?? component.id, fieldId, itemId), path, componentId: component.id, fieldId, itemId, disabled: unavailable, formKey:scopeKey, component, binding });
    }
    const next = [...ancestors, id];
    if (Array.isArray(component.children)) {
      for (const child of component.children) if (typeof child === "string") walk(child, binding, itemId, scope, scopeKey, unavailable, next);
    } else if (isChildTemplate(component.children)) {
      const children = component.children;
      const rows = resolveValue({path:children.path}, binding, functions);
      const base = readBindingPointer({path:children.path},binding);
      const template = state.components[children.componentId];
      if (!Array.isArray(rows) || !base || !template) return;
      rows.forEach((_row,index) => {
        const rowBinding = {...binding,itemPointer:`${base}/${index}`};
        const declaredId = resolveValue(template.itemId,rowBinding,functions);
        const rowId = typeof declaredId === "string" && declaredId.trim() ? declaredId : undefined;
        walk(children.componentId,rowBinding,rowId,scope,scopeKey,unavailable,next);
      });
    }
  }
  if (state.rootComponentId) walk(state.rootComponentId,{dataModel:state.dataModel,itemPointer:null},undefined,null,null,false,[]);
  return fields;
}

const controlKinds: Readonly<Record<string, FieldValidationComponent>> = {
  "lp.input-field": "lp.input-field",
  "lp.select": "lp.select",
  "lp.checkbox": "lp.checkbox",
  "lp.choice-group": "lp.choice-group",
  "lp.slider": "lp.slider",
};

/**
 * The choices a select or choice group can hold now: its enabled options, plus disabled
 * ones the Host's current value already holds. Foundation accepts a disabled option as a
 * Host value (`catalog/controls.py`), so the Host may keep one; a user cannot add one.
 */
export function availableChoices(
  component: A2uiComponent,
  binding: BindingContext,
  functions?: Readonly<Record<string, ValueFunction>>,
  hostData: unknown = binding.dataModel,
): ReadonlySet<string> {
  const held = typeof component.valuePath === "string" ? readPointer(hostData, component.valuePath) : undefined;
  const kept = Array.isArray(held) ? held : [held];
  return new Set(normalizeControlOptions(resolveValue(component.options, binding, functions))
    .filter(option => !option.disabled || kept.includes(option.value))
    .map(option => option.value));
}

/**
 * The one validity check for a control's value. Every control shows it, sets it as the
 * native custom validity (so a form submit stops on it and focuses the field), and reports
 * it through `onInputChange`. `hostData` is the Host's current data model, which decides
 * the disabled choices the Host keeps.
 */
export function validateControlValue(
  component: A2uiComponent,
  binding: BindingContext,
  value: unknown,
  functions?: Readonly<Record<string, ValueFunction>>,
  hostData: unknown = binding.dataModel,
): {errorCode: string; message: string} | null {
  const kind = controlKinds[legacyFoundationComponentAliases[component.component] ?? component.component];
  if (!kind || component.disabled === true) return null;
  const props = {...component};
  if (kind === "lp.slider") {
    for (const key of ["min", "max", "step"]) props[key] = resolveValue(component[key], binding, functions);
  }
  const local = validateFieldValue(kind, props, value);
  if (local) return local;
  if (kind !== "lp.select" && kind !== "lp.choice-group") return null;
  const available = availableChoices(component, binding, functions, hostData);
  const values = Array.isArray(value) ? value : value === "" ? [] : [value];
  if (values.every(entry => typeof entry === "string" && available.has(entry))) return null;
  return {errorCode: "draft_unavailable", message: "This selection is no longer available. Choose another option or clear the selection."};
}

/** A multiple-choice toggle replaces any choice the group can no longer hold, so the user's action always resolves it. */
export function toggleAvailableChoice(
  component: A2uiComponent,
  binding: BindingContext,
  current: readonly string[],
  value: string,
  checked: boolean,
  functions?: Readonly<Record<string, ValueFunction>>,
  hostData: unknown = binding.dataModel,
): string[] {
  const available = availableChoices(component, binding, functions, hostData);
  return toggleChoiceValue(current.filter(entry => available.has(entry)), value, checked);
}

// A value the control can no longer hold after a refresh: a withdrawn choice, or a slider
// position outside a new range. The user cannot produce either, so only a refresh does.
const staleValueCodes = new Set(["draft_unavailable", "invalid_slider_value"]);

/**
 * Whether a saved edit is a stale draft conflict: its field is gone, disabled or ambiguous,
 * or the field can no longer hold the edited value. This is the only thing that pauses a
 * form or an action; ordinary validity never does.
 */
function isStaleDraft(field: Field | undefined, value: unknown, hostData: unknown, functions?: Readonly<Record<string, ValueFunction>>): boolean {
  if (!field || field.disabled) return true;
  const error = validateControlValue(field.component,field.binding,value,functions,hostData);
  return error !== null && staleValueCodes.has(error.errorCode);
}

/** Only readers of an invalid field are prevented from calculating. Other content stays usable. */
export function calculationInputErrors(
  state: A2uiSurfaceState,
  dataModel: unknown,
  blockedPaths: ReadonlySet<string>,
  functions?: Readonly<Record<string, ValueFunction>>,
): ReadonlyMap<string, CalculationFailure> {
  const errors = new Map<string, CalculationFailure>();
  for (const path of blockedPaths) errors.set(path, { kind: "calculation-error", code: "invalid_input", path });
  for (const field of fieldsIn({ ...state, dataModel }, functions)) {
    const invalid = validateControlValue(field.component, field.binding, readPointer(dataModel, field.path), functions, state.dataModel);
    if (!invalid) continue;
    const label = resolveString(field.component.label, field.binding, functions);
    const locale = surfaceLanguage(state.rendererHints);
    const message = fieldMessageWithLabel(label, fieldErrorMessage(invalid, field.component, locale), locale);
    errors.set(field.path, { kind: "calculation-error", code: "invalid_input", path: field.path, message });
  }
  return errors;
}

export function createInputDraft(state: A2uiSurfaceState, change: A2uiInputChange, functions?: Readonly<Record<string, ValueFunction>>): InputDraft | null {
  const fields = fieldsIn(state,functions);
  const matches = fields.filter(field => field.componentId === change.componentId && field.fieldId === change.fieldId && field.path === change.path && field.itemId === change.itemId);
  const field = matches.length === 1 ? matches[0] : undefined;
  if (!field || field.disabled || fields.filter(other=>other.key===field.key).length !== 1) return null;
  return {key:field.key,change,formKey:field.formKey};
}

export function reconcileInputDrafts(state: A2uiSurfaceState | null, drafts: Readonly<Record<string, InputDraft>>, functions?: Readonly<Record<string, ValueFunction>>): {dataModel: unknown; conflicts: DraftConflict[]; blockedInputPaths: ReadonlySet<string>; blockedFormKeys: ReadonlySet<string>} {
  const fields = state ? fieldsIn(state,functions) : [];
  let dataModel: unknown = state?.dataModel ?? {};
  const conflicts: DraftConflict[] = [];
  const blockedInputPaths = new Set<string>(), blockedFormKeys = new Set<string>();
  for (const [key,draft] of Object.entries(drafts)) {
    const matches = fields.filter(field => field.key === key);
    const field = matches.length === 1 ? matches[0] : undefined;
    // A mounted, enabled field keeps the user's value until they replace or clear it.
    if (field && !field.disabled) dataModel = writePointer(dataModel,field.path,draft.change.value);
    if (!isStaleDraft(field,draft.change.value,state?.dataModel,functions)) continue;
    const formKey = field?.formKey ?? draft.formKey;
    conflicts.push({key,change:{...draft.change,path:field?.path ?? draft.change.path},formKey});
    // Current field paths follow stable item identity; an old row index may now name another row.
    for (const match of matches) blockedInputPaths.add(match.path);
    if (!matches.length && draft.change.itemId === undefined && state && !fields.some(other=>other.path===draft.change.path) && readPointer(state.dataModel,draft.change.path) !== undefined) {
      blockedInputPaths.add(draft.change.path);
    }
    if (formKey) blockedFormKeys.add(formKey);
  }
  return {dataModel,conflicts,blockedInputPaths,blockedFormKeys};
}

/**
 * The drafts left when the user discards the stale ones. Those fields show the Host's current
 * values again, which is the way out when no available choice is left to pick.
 */
export function discardStaleDrafts(drafts: Readonly<Record<string, InputDraft>>, conflicts: readonly DraftConflict[]): Record<string, InputDraft> {
  const stale = new Set(conflicts.map(conflict => conflict.key));
  return Object.fromEntries(Object.entries(drafts).filter(([key]) => !stale.has(key)));
}
