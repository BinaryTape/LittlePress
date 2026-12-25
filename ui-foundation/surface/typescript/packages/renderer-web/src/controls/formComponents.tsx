import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, CompositionEvent as ReactCompositionEvent, FormEvent, KeyboardEvent as ReactKeyboardEvent } from "react";
import { type A2uiComponent } from "../core/messages.ts";
import {
  readBindingPointer,
  resolveBoolean,
  resolveString,
  resolveStringList,
  resolveValue,
} from "../core/binding.ts";
import { readPointer } from "../core/pointer.ts";
import {
  firstInvalidPanelIndex,
  formatSliderValue,
  formSubmitIsEnabled,
  inputEntryHints,
  normalizeControlOptions,
  normalizeSliderMarks,
  selectVisibleSliderMarkLabels,
  type SliderMark,
} from "./controlState.ts";
import { surfaceIsStreaming } from "./actionDispatch.ts";
import { formKeyOf, renderedFieldKey, toggleAvailableChoice, validateControlValue } from "./inputDrafts.ts";
import { fieldCopy, fieldErrorMessage, fieldMessageWithLabel, isChineseLanguage, surfaceLanguage } from "./fieldMessages.ts";
import { formProgressCopy, formSubmitState, requiredFieldsLeftCopy, requiredShown, validateForm } from "./formProgress.ts";
import { LucideIcon, isLucideIconName } from "../core/LucideIcon.tsx";
import {
  actionIsBlocked,
  childContext,
  resolveAction,
  type A2uiInputValue,
  type ComponentRenderer,
  type FormFeedback,
  type RenderContext,
} from "../core/context.ts";
import {
  accessibilityLabel,
  numberValue,
  renderChildren,
  surfaceLocale,
  text,
  withFallback,
} from "../core/baseComponents.tsx";
import { RenderComponent } from "../core/registry.tsx";

const inputTypes = new Set(["text", "email", "tel", "url", "number", "date", "time", "datetime-local", "textarea", "password"]);
const boundedInputTypes = new Set(["date", "time", "datetime-local"]);

// `key` marks the field's wrapper so A2uiSurface can find it again after a discard.
function controlIdentity(component: A2uiComponent, context: RenderContext): { fieldId: string; path: string | null; key: string } {
  return {
    key: renderedFieldKey(context.state, context.ancestors, component, context.itemId),
    fieldId: typeof component.fieldId === "string" ? component.fieldId : component.id,
    path: typeof component.valuePath === "string" && component.valuePath.startsWith("/data/")
      ? component.valuePath
      : null,
  };
}

function describedBy(...ids: (string | null)[]): string | undefined {
  const present = ids.filter((id): id is string => Boolean(id));
  return present.length > 0 ? present.join(" ") : undefined;
}

export function isControlDisabled(component: A2uiComponent, context: RenderContext): boolean {
  return component.disabled === true || surfaceIsStreaming(context.state);
}

/**
 * The local message a field shows. Inside a form, a field the user has not changed shows none
 * until the form refuses a submit; a stale draft always says so, since only an edit leaves one.
 */
function shownError<T extends { errorCode: string }>(local: T | null, key: string, context: RenderContext): T | null {
  const form = context.form;
  if (!local || !form || form.showErrors || form.touched.has(key) || local.errorCode === "draft_unavailable") return local;
  return null;
}

export function emitInputChange(
  component: A2uiComponent,
  context: RenderContext,
  fieldId: string,
  path: string | null,
  value: A2uiInputValue,
  valid: boolean,
  errorCode: string | null,
) {
  if (!path || surfaceIsStreaming(context.state)) return;
  context.form?.touch(renderedFieldKey(context.state, context.ancestors, component, context.itemId));
  context.onInputChange?.({
    surfaceId: context.state.surfaceId,
    componentId: component.id,
    component: component.component,
    fieldId,
    path,
    ...(context.itemId ? {itemId: context.itemId} : {}),
    value,
    valid,
    errorCode,
  });
}

function scheduleFirstInvalidFocus(event: FormEvent<HTMLFormElement>) {
  const firstInvalid = event.currentTarget.querySelector<HTMLElement>("input:invalid, select:invalid, textarea:invalid");
  if (firstInvalid !== event.target) return;
  event.preventDefault();
  const focus = () => firstInvalid.focus();
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(focus);
  else queueMicrotask(focus);
}

function RequiredMark() {
  return <span aria-hidden="true">*</span>;
}

function InputField({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const generatedId = useId();
  const controlRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const { fieldId, path, key } = controlIdentity(component, context);
  const label = text(component, "label", context);
  const value = path ? readPointer(context.binding.dataModel, path) : null;
  const currentValue = typeof value === "string" || typeof value === "number" ? String(value) : "";
  // leadingIcon, placeholder and hint are declared on lp.input-field; the native
  // renderers already show all three.
  const icon = text(component, "leadingIcon", context);
  const placeholder = text(component, "placeholder", context);
  const hint = text(component, "hint", context);
  const declaredInputType = inputTypes.has(String(component.inputType)) ? String(component.inputType) : "text";
  const secret = declaredInputType === "password";
  const inputType = component.validation === "integer" && !secret ? "text" : declaredInputType;
  // A password shows as dots until the person asks to see it; the toggle never reads it out.
  const [revealed, setRevealed] = useState(false);
  const compositionInProgress = useRef(false);
  const [compositionText, setCompositionText] = useState<string | null>(null);
  const min = boundedInputTypes.has(inputType) && typeof component.min === "string" ? component.min : undefined;
  const max = boundedInputTypes.has(inputType) && typeof component.max === "string" ? component.max : undefined;
  const local = validateControlValue(component, context.binding, currentValue, context.valueFunctions, context.state.dataModel);
  // The Host's own verdict on the value, such as "already registered". Compose and SwiftUI
  // draw it the same way. It never blocks submission: the Host checks the submitted value
  // again, and a stale message must not trap the user.
  const hostError = text(component, "error", context)?.trim() || null;
  const shown = shownError(local, key, context);
  const errorMessage = shown ? fieldErrorMessage(shown, component, surfaceLocale(context)) : hostError;
  const controlId = `${generatedId}-${fieldId}`;
  const hintId = hint ? `${controlId}-hint` : null;
  const errorId = errorMessage ? `${controlId}-error` : null;
  useEffect(() => {
    controlRef.current?.setCustomValidity(local ? fieldErrorMessage(local, component, surfaceLocale(context)) : "");
  }, [local?.message]);
  // The keyboard follows what the field accepts; see `inputEntryHints`.
  const hints = inputEntryHints(inputType, component.validation);
  const disabled = isControlDisabled(component, context);
  const lastNotifiedValue = useRef<string | null>(null);
  useLayoutEffect(() => { lastNotifiedValue.current = null; }, [currentValue, key]);
  const commitValue = (nextValue: string) => {
    if (disabled) return;
    if (nextValue === currentValue || nextValue === lastNotifiedValue.current) return;
    lastNotifiedValue.current = nextValue;
    const next = validateControlValue(component, context.binding, nextValue, context.valueFunctions, context.state.dataModel);
    emitInputChange(component, context, fieldId, path, nextValue, next === null, next?.errorCode ?? null);
  };
  const sharedProps = {
    inputMode: hints.inputMode,
    autoComplete: hints.autoComplete,
    autoCapitalize: hints.autoCapitalize,
    spellCheck: hints.spellCheck,
    ref: (node: HTMLInputElement | HTMLTextAreaElement | null) => { controlRef.current = node; },
    id: controlId,
    name: fieldId,
    value: compositionText ?? currentValue,
    placeholder: placeholder ?? undefined,
    required: requiredShown(component),
    disabled,
    "aria-invalid": Boolean(errorMessage),
    "aria-describedby": describedBy(hintId, errorId),
    "aria-errormessage": errorId ?? undefined,
    onChange: (event: FormEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const nextValue = event.currentTarget.value;
      if (compositionInProgress.current) { setCompositionText(nextValue); return; }
      commitValue(nextValue);
    },
    onCompositionStart: () => {
      compositionInProgress.current = true;
      setCompositionText(currentValue);
    },
    onCompositionEnd: (event: ReactCompositionEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (!compositionInProgress.current) return;
      compositionInProgress.current = false;
      setCompositionText(null);
      commitValue(event.currentTarget.value);
    },
  };
  return withFallback(component, Boolean(label && path), (
    <div className="lp-field" data-invalid={errorMessage ? "true" : undefined} data-a2ui-field={key}>
      <label className="lp-field-label" htmlFor={controlId}>{label}{requiredShown(component) ? <RequiredMark /> : null}</label>
      <span className="lp-field-shell">
        {isLucideIconName(icon) ? <LucideIcon name={icon} size="sm" tone="muted" /> : null}
        {inputType === "textarea" ? (
          <textarea
            {...sharedProps}
            onInput={sharedProps.onChange}
            rows={typeof component.rows === "number" && Number.isInteger(component.rows) && component.rows >= 2 && component.rows <= 12
              ? component.rows
              : 4}
          />
        ) : (
          <input
            {...sharedProps}
            onInput={sharedProps.onChange}
            type={secret && revealed ? "text" : inputType}
            min={min}
            max={max}
          />
        )}
        {secret ? (
          <PasswordToggle controlId={controlId} revealed={revealed} disabled={disabled} context={context}
            onToggle={() => setRevealed((shown) => !shown)} />
        ) : null}
      </span>
      {hint ? <span id={hintId ?? undefined} className="lp-field-hint">{hint}</span> : null}
      {errorMessage ? (
        // A Host error arrives after the user acted, so it is announced when it appears;
        // local messages follow typing and are read through aria-describedby instead.
        <span id={errorId ?? undefined} className="lp-field-error" role={shown ? undefined : "alert"}>{errorMessage}</span>
      ) : null}
    </div>
  ));
}

/**
 * Shows or hides a password field's value. Its name says what pressing it does, so a screen
 * reader hears "Show password" or "Hide password" and never the value itself.
 */
export function PasswordToggle({ controlId, revealed, disabled, context, onToggle }: {
  controlId: string; revealed: boolean; disabled: boolean; context: RenderContext; onToggle: () => void;
}) {
  const copy = fieldCopy(surfaceLocale(context));
  return (
    <button
      type="button"
      className="lp-field-reveal"
      aria-controls={controlId}
      aria-label={revealed ? copy.hidePassword : copy.showPassword}
      disabled={disabled}
      onClick={onToggle}
    >
      <LucideIcon name={revealed ? "eye-off" : "eye"} size="sm" decorative />
    </button>
  );
}

export const renderInputField: ComponentRenderer = (component, context) => <InputField component={component} context={context} />;

function selectionCopy(context: RenderContext) {
  const chinese = isChineseLanguage(surfaceLanguage(context.state.rendererHints));
  return chinese ? {
    clear: "清除选择", empty: "请选择", unavailable: "原选择已不可用",
    recovery: "原选择已不可用。请选择其他选项，或清除选择。",
    requiredRecovery: "原选择已不可用。请选择其他选项。",
    clearRecovery: "原选择已不可用。请清除选择。",
    gone: "原选择已不可用。",
  } : {
    clear: "Clear selection", empty: "Choose an option", unavailable: "Unavailable selection",
    recovery: "This selection is no longer available. Choose another option or clear the selection.",
    requiredRecovery: "This selection is no longer available. Choose another option.",
    clearRecovery: "This selection is no longer available. Clear the selection.",
    gone: "This selection is no longer available.",
  };
}

function choiceValidation(component: A2uiComponent, context: RenderContext, value: A2uiInputValue) {
  const error = validateControlValue(component,context.binding,value,context.valueFunctions,context.state.dataModel);
  if (error?.errorCode !== "draft_unavailable") return error;
  const copy = selectionCopy(context);
  // Name only the ways out this field offers; with no option left to pick, the surface's
  // status offers to discard the change.
  const pickable = normalizeControlOptions(resolveValue(component.options, context.binding, context.valueFunctions)).some(option => !option.disabled);
  const required = component.required === true;
  return {errorCode: "draft_unavailable", message: pickable
    ? required ? copy.requiredRecovery : copy.recovery
    : required ? copy.gone : copy.clearRecovery};
}

function SelectControl({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const generatedId = useId();
  const controlRef = useRef<HTMLSelectElement | null>(null);
  const copy = selectionCopy(context);
  const { fieldId, path, key } = controlIdentity(component, context);
  const label = text(component, "label", context);
  const placeholder = text(component, "placeholder", context);
  const options = normalizeControlOptions(resolveValue(component.options, context.binding, context.valueFunctions));
  const bound = path ? readPointer(context.binding.dataModel, path) : null;
  const currentValue = typeof bound === "string" ? bound : "";
  const required = component.required === true;
  const disabled = isControlDisabled(component, context);
  const local = choiceValidation(component,context,currentValue);
  const shown = shownError(local, key, context);
  const controlId = `${generatedId}-${fieldId}`;
  const errorId = shown ? `${controlId}-error` : null;
  useEffect(() => { controlRef.current?.setCustomValidity(local?.message ?? ""); }, [local?.message]);
  return withFallback(component, Boolean(label && path), (
    <div className="lp-field" data-invalid={shown ? "true" : undefined} data-a2ui-field={key}>
      <label className="lp-field-label" htmlFor={controlId}>{label}{requiredShown(component) ? <RequiredMark /> : null}</label>
      <span className="lp-field-shell">
        <select
          ref={controlRef}
          id={controlId}
          name={fieldId}
          value={currentValue}
          required={requiredShown(component)}
          disabled={disabled}
          aria-invalid={Boolean(shown)}
          aria-describedby={errorId ?? undefined}
          aria-errormessage={errorId ?? undefined}
          onChange={(event) => {
            if (disabled) return;
            const nextValue = event.currentTarget.value;
            const next = validateControlValue(component, context.binding, nextValue, context.valueFunctions, context.state.dataModel);
            emitInputChange(component, context, fieldId, path, nextValue, next === null, next?.errorCode ?? null);
          }}
        >
          {!required || placeholder || currentValue === "" ? <option value="">{placeholder ?? copy.empty}</option> : null}
          {currentValue && !options.some(option => option.value === currentValue) ? <option value={currentValue} disabled>{copy.unavailable}</option> : null}
          {options.map((option) => (
            <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>
          ))}
        </select>
      </span>
      {!required && currentValue !== "" ? <button type="button" className="lp-btn ghost" disabled={disabled} aria-label={`${copy.clear}: ${label}`} onClick={() => {
        if (disabled) return;
        controlRef.current?.focus();
        emitInputChange(component,context,fieldId,path,"",true,null);
      }}>{copy.clear}</button> : null}
      {shown ? <span id={errorId ?? undefined} className="lp-field-error">{shown.message}</span> : null}
    </div>
  ));
}

function CheckboxControl({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const generatedId = useId();
  const { fieldId, path, key } = controlIdentity(component, context);
  const label = text(component, "label", context);
  const bound = path ? readPointer(context.binding.dataModel, path) : null;
  const checked = bound === true;
  const required = requiredShown(component);
  const disabled = isControlDisabled(component, context);
  const lineThrough = component.lineThrough === true && checked;
  const local = shownError(validateControlValue(component, context.binding, checked, context.valueFunctions, context.state.dataModel), key, context);
  const controlId = `${generatedId}-${fieldId}`;
  const errorId = local ? `${controlId}-error` : null;
  return withFallback(component, Boolean(label && path), (
    <div className="lp-field lp-check-field" data-invalid={local ? "true" : undefined} data-a2ui-field={key}>
      <span className="lp-check-option" data-line-through={lineThrough ? "true" : undefined}>
        <input
          id={controlId}
          name={fieldId}
          type="checkbox"
          checked={checked}
          required={required}
          disabled={disabled}
          aria-invalid={Boolean(local)}
          aria-describedby={errorId ?? undefined}
          aria-errormessage={errorId ?? undefined}
          onChange={(event) => {
            if (disabled) return;
            const nextValue = event.currentTarget.checked;
            const next = validateControlValue(component, context.binding, nextValue, context.valueFunctions, context.state.dataModel);
            emitInputChange(component, context, fieldId, path, nextValue, next === null, next?.errorCode ?? null);
          }}
        />
        <label htmlFor={controlId}>{label}{required ? <RequiredMark /> : null}</label>
      </span>
      {local ? <span id={errorId ?? undefined} className="lp-field-error">{local.message}</span> : null}
    </div>
  ));
}

function ChoiceGroup({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const generatedId = useId();
  const groupRef = useRef<HTMLFieldSetElement | null>(null);
  const copy = selectionCopy(context);
  const firstInputRef = useRef<HTMLInputElement | null>(null);
  const { fieldId, path, key } = controlIdentity(component, context);
  const label = text(component, "label", context);
  const options = normalizeControlOptions(resolveValue(component.options, context.binding, context.valueFunctions));
  const bound = path ? readPointer(context.binding.dataModel, path) : null;
  const multiple = component.multiple === true;
  const segmented = !multiple && component.variant === "segmented";
  const currentList = Array.isArray(bound) ? bound.filter((entry): entry is string => typeof entry === "string") : [];
  const currentSingle = typeof bound === "string" ? bound : "";
  const required = component.required === true;
  const disabled = isControlDisabled(component, context);
  const local = choiceValidation(component,context,multiple ? currentList : currentSingle);
  const shown = shownError(local, key, context);
  const errorId = shown ? `${generatedId}-${fieldId}-error` : null;
  const validationIndex = options.findIndex((option) => !option.disabled);

  // Runs after every render: the element carrying the error changes when options are refreshed.
  useEffect(() => {
    firstInputRef.current?.setCustomValidity(local?.message ?? "");
  });

  return withFallback(component, Boolean(label && path), (
    <fieldset
      ref={groupRef}
      tabIndex={-1}
      className="lp-field lp-choice-group"
      data-variant={segmented ? "segmented" : undefined}
      data-a2ui-field={key}
      disabled={disabled}
      aria-invalid={Boolean(shown)}
      aria-describedby={errorId ?? undefined}
    >
      <legend className="lp-field-label">{label}{requiredShown(component) ? <RequiredMark /> : null}</legend>
      <div className={segmented ? "lp-segmented-options" : "lp-choice-options"}>
        {options.map((option, index) => {
          const optionId = `${generatedId}-${fieldId}-${index}`;
          const checked = multiple ? currentList.includes(option.value) : currentSingle === option.value;
          const optionDisabled = disabled || option.disabled;
          if (segmented) {
            return (
              <label
                key={option.value}
                htmlFor={optionId}
                className="lp-segmented-option"
                data-selected={checked ? "true" : undefined}
                data-disabled={optionDisabled ? "true" : undefined}
              >
                <input
                  ref={index === validationIndex ? firstInputRef : undefined}
                  id={optionId}
                  className="lp-segmented-input"
                  name={fieldId}
                  type="radio"
                  value={option.value}
                  checked={checked}
                  required={requiredShown(component)}
                  disabled={optionDisabled}
                  aria-describedby={errorId ?? undefined}
                  onChange={() => {
                    if (disabled) return;
                    const next = validateControlValue(component, context.binding, option.value, context.valueFunctions, context.state.dataModel);
                    emitInputChange(component, context, fieldId, path, option.value, next === null, next?.errorCode ?? null);
                  }}
                />
                <span>{option.label}</span>
              </label>
            );
          }
          return (
            <span key={option.value} className="lp-check-option">
              <input
                ref={index === validationIndex ? firstInputRef : undefined}
                id={optionId}
                name={fieldId}
                type={multiple ? "checkbox" : "radio"}
                value={option.value}
                checked={checked}
                required={!multiple && requiredShown(component)}
                disabled={optionDisabled}
                aria-describedby={errorId ?? undefined}
                onChange={(event) => {
                  if (disabled) return;
                  const nextValue = multiple
                    ? toggleAvailableChoice(component, context.binding, currentList, option.value, event.currentTarget.checked, context.valueFunctions, context.state.dataModel)
                    : option.value;
                  const next = validateControlValue(component, context.binding, nextValue, context.valueFunctions, context.state.dataModel);
                  emitInputChange(component, context, fieldId, path, nextValue, next === null, next?.errorCode ?? null);
                }}
              />
              <label htmlFor={optionId}>{option.label}</label>
            </span>
          );
        })}
      </div>
      {!required && (!segmented || local?.errorCode === "draft_unavailable") && (multiple ? currentList.length > 0 : currentSingle !== "") ? <button type="button" className="lp-btn ghost" disabled={disabled} aria-label={`${copy.clear}: ${label}`} onClick={() => {
        if (disabled) return;
        // An all-disabled group still has a stable focus target after the button disappears.
        if (firstInputRef.current) firstInputRef.current.focus();
        else groupRef.current?.focus();
        emitInputChange(component,context,fieldId,path,multiple ? [] : "",true,null);
      }}>{copy.clear}</button> : null}
      {shown ? <span id={errorId ?? undefined} className="lp-field-error">{shown.message}</span> : null}
    </fieldset>
  ));
}

function SliderControl({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const generatedId = useId();
  const controlRef = useRef<HTMLInputElement | null>(null);
  const { fieldId, path, key } = controlIdentity(component, context);
  const label = text(component, "label", context);
  const min = numberValue(component, "min", context) ?? 0;
  const max = numberValue(component, "max", context) ?? 100;
  const step = numberValue(component, "step", context) ?? 1;
  const bound = path ? readPointer(context.binding.dataModel, path) : null;
  const currentValue = typeof bound === "number" && Number.isFinite(bound) ? bound : min;
  const disabled = isControlDisabled(component, context);
  const marks = normalizeSliderMarks(resolveValue(component.marks, context.binding, context.valueFunctions), min, max);
  const valueDisplay = formatSliderValue(currentValue, marks);
  const local = validateControlValue(component, context.binding, currentValue, context.valueFunctions, context.state.dataModel);
  const shown = shownError(local, key, context);
  const valid = shown === null;
  const controlId = `${generatedId}-${fieldId}`;
  const errorId = shown ? `${controlId}-error` : null;
  useEffect(() => { controlRef.current?.setCustomValidity(local?.message ?? ""); }, [local?.message]);
  return withFallback(component, Boolean(label && path), (
    <div className="lp-field lp-slider-field" data-invalid={shown ? "true" : undefined} data-a2ui-field={key}>
      <span className="lp-slider-label-row">
        <label className="lp-field-label" htmlFor={controlId}>{label}</label>
        <output htmlFor={controlId}>{valueDisplay}</output>
      </span>
      <input
        ref={controlRef}
        id={controlId}
        className="lp-slider"
        style={{ "--lp-range-progress": `${valid ? (currentValue - min) / (max - min) * 100 : 0}%` } as CSSProperties}
        name={fieldId}
        type="range"
        min={min}
        max={max}
        step={step}
        value={currentValue}
        disabled={disabled}
        aria-invalid={!valid}
        aria-valuetext={!valid ? `${valueDisplay}. ${shown?.message}` : valueDisplay !== String(currentValue) ? valueDisplay : undefined}
        aria-describedby={errorId ?? undefined}
        aria-errormessage={errorId ?? undefined}
        onChange={(event) => {
          if (disabled) return;
          const nextValue = event.currentTarget.valueAsNumber;
          const next = validateControlValue(component, context.binding, nextValue, context.valueFunctions, context.state.dataModel);
          emitInputChange(component, context, fieldId, path, nextValue, next === null, next?.errorCode ?? null);
        }}
      />
      {marks.length > 0 ? <SliderMarks marks={marks} currentValue={currentValue} /> : null}
      {shown ? <span id={errorId ?? undefined} className="lp-field-error">{shown.message}</span> : null}
    </div>
  ));
}

function SliderMarks({ marks, currentValue }: { marks: readonly SliderMark[]; currentValue: number }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const probeRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const marksKey = marks.map((mark) => `${mark.value}:${mark.label ?? ""}`).join("|");
  const [measured, setMeasured] = useState<{
    key: string;
    containerWidth: number;
    widths: readonly number[];
  }>({ key: "", containerWidth: 0, widths: [] });

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const measure = () => {
      const containerWidth = container.getBoundingClientRect().width;
      const widths = marks.map((mark, index) => {
        if (!mark.label) return 0;
        const node = probeRefs.current[index];
        return node ? Math.ceil(node.getBoundingClientRect().width) + 2 : 0;
      });
      setMeasured((previous) => {
        if (
          previous.key === marksKey
          && Math.abs(previous.containerWidth - containerWidth) < 0.5
          && previous.widths.length === widths.length
          && previous.widths.every((value, idx) => value === widths[idx])
        ) {
          return previous;
        }
        return { key: marksKey, containerWidth, widths };
      });
    };
    measure();
    const cleanups: (() => void)[] = [];
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(measure);
      observer.observe(container);
      for (let index = 0; index < marks.length; index += 1) {
        const probe = probeRefs.current[index];
        if (probe) observer.observe(probe);
      }
      cleanups.push(() => observer.disconnect());
    }
    if (typeof MutationObserver !== "undefined") {
      const surfaceRoot = container.closest(".a2ui-surface") ?? document.documentElement;
      const mutationObserver = new MutationObserver(measure);
      mutationObserver.observe(surfaceRoot, { attributes: true, attributeFilter: ["style", "class", "data-pack"] });
      if (surfaceRoot !== document.documentElement && document.documentElement) {
        mutationObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class"] });
      }
      cleanups.push(() => mutationObserver.disconnect());
    }
    if (typeof document !== "undefined" && document.fonts?.ready) {
      let active = true;
      void document.fonts.ready.then(() => { if (active) measure(); });
      cleanups.push(() => { active = false; });
    }
    return () => { for (const cleanup of cleanups) cleanup(); };
  }, [marks, marksKey]);

  const hasLabels = marks.some((mark) => Boolean(mark.label));
  const ready = measured.key === marksKey && measured.containerWidth > 0 && measured.widths.length === marks.length;
  const placement = ready
    ? selectVisibleSliderMarkLabels(
      marks.map((mark, index) => ({
        ratio: mark.ratio,
        width: measured.widths[index] ?? 0,
        active: Math.abs(mark.value - currentValue) <= 1e-9,
      })),
      measured.containerWidth,
      8,
      9,
    )
    : null;

  return (
    <div ref={containerRef} className="lp-slider-marks" aria-hidden="true">
      {hasLabels ? (
        <div className="lp-slider-mark-probe">
          {marks.map((mark, index) => (
            mark.label ? (
              <span
                key={mark.value}
                ref={(node) => { probeRefs.current[index] = node; }}
                className="lp-slider-mark-probe-item"
              >
                {mark.label}
              </span>
            ) : null
          ))}
        </div>
      ) : null}
      <div className="lp-slider-mark-ticks">
        {marks.map((mark) => {
          const active = Math.abs(mark.value - currentValue) <= 1e-9;
          return (
            <span
              key={mark.value}
              className="lp-slider-mark-tick"
              style={{ "--lp-mark-ratio": String(mark.ratio) } as CSSProperties}
              data-value={String(mark.value)}
              data-active={active ? "true" : undefined}
            />
          );
        })}
      </div>
      {hasLabels && (!placement || placement.visible.size > 0) ? (
        <div className="lp-slider-mark-labels">
          {marks.map((mark, index) => {
            if (!mark.label) return null;
            if (placement && !placement.visible.has(index)) return null;
            const active = Math.abs(mark.value - currentValue) <= 1e-9;
            const edge = mark.ratio <= 0.01 ? "start" : mark.ratio >= 0.99 ? "end" : undefined;
            const placedLeft = placement?.lefts.get(index);
            return (
              <span
                key={mark.value}
                className="lp-slider-mark-label"
                style={placedLeft !== undefined
                  ? { left: `${placedLeft}px` }
                  : ({ "--lp-mark-ratio": String(mark.ratio) } as CSSProperties)}
                data-value={String(mark.value)}
                data-active={active ? "true" : undefined}
                data-edge={placedLeft === undefined ? edge : undefined}
                data-placed={placedLeft !== undefined ? "true" : undefined}
              >
                {mark.label}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function isPromiseLike(value: unknown): value is PromiseLike<void> {
  return (typeof value === "object" || typeof value === "function")
    && value !== null
    && "then" in value
    && typeof (value as { then?: unknown }).then === "function";
}

/** Moves focus to a field by its draft key, when native validity did not already move it. */
function focusField(form: HTMLFormElement, key: string) {
  const wrapper = Array.from(form.querySelectorAll<HTMLElement>("[data-a2ui-field]")).find((node) => node.dataset.a2uiField === key);
  wrapper?.querySelector<HTMLElement>("input:not(:disabled), select:not(:disabled), textarea:not(:disabled)")?.focus();
}

/**
 * The form's progress line: what is drawn, and a polite live region read in its place. The
 * region's words change only when the count of done or counted required fields changes, so a
 * screen reader hears each change once and nothing while the user types within a field.
 */
function FormProgress({ done, total, locale, visible }: { done: number; total: number; locale: unknown; visible: boolean }) {
  const copy = formProgressCopy(done, total, locale);
  return (
    <>
      {visible ? <p className="lp-form-progress" data-complete={done === total ? "true" : undefined} aria-hidden="true">{copy.shown}</p> : null}
      <span className="lp-visually-hidden" aria-live="polite" aria-atomic="true">{visible ? copy.spoken : ""}</span>
    </>
  );
}

function FormControl({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const generatedId = useId();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const touch = useCallback((key: string) => {
    setTouched((previous) => previous.has(key) ? previous : new Set(previous).add(key));
  }, []);
  const feedback = useMemo<FormFeedback>(() => ({ showErrors, touched, touch }), [showErrors, touched, touch]);
  const title = text(component, "title", context);
  const submitLabel = text(component, "submitLabel", context);
  const disabled = isControlDisabled(component, context);
  const action = resolveAction(component.submitAction, component, context);
  const dispatchBlocked = Boolean(action && context.actionSession?.blocked(action, context));
  // Only a stale draft pauses the form; invalid fields keep the submit available and are
  // caught when it is pressed.
  const paused = actionIsBlocked(component.submitAction,component,context);
  const titleId = title ? `${generatedId}-title` : undefined;
  const statusId = `${generatedId}-status`;
  const leftId = `${generatedId}-left`;
  const nested = context.ancestors.some((id) => {
    const name = context.state.components[id]?.component;
    return name === "lp.form" || name === "LPForm_Default";
  });
  if (nested) {
    return <div className="lp-form" data-a2ui-component={component.component} data-a2ui-form={formKeyOf(component.id, context.itemId)}>{renderChildren(component, context)}</div>;
  }
  // The one result the progress line, the submit button and the submit itself all read.
  const validation = validateForm(context.state, component, context.binding, context.ancestors, context.itemId, context.valueFunctions);
  const left = validation.requiredTotal - validation.requiredDone;
  const locale = surfaceLocale(context);
  const submit = formSubmitState(!dispatchBlocked && formSubmitIsEnabled({ hasSubmitAction: Boolean(action), disabled, pending, paused }), validation);
  // Missing required fields mute the button without disabling it: pressing it shows what is missing.
  const incomplete = submit === "incomplete";
  return withFallback(component, Boolean(submitLabel && action), (
    <form
      className="lp-form"
      data-a2ui-form={formKeyOf(component.id, context.itemId)}
      noValidate
      aria-labelledby={titleId}
      aria-label={title ? undefined : accessibilityLabel(component, context)}
      aria-describedby={pending || failed ? statusId : undefined}
      aria-busy={pending || Boolean(action && context.actionSession?.pending(action, context))}
      onInvalidCapture={scheduleFirstInvalidFocus}
      onSubmit={(event) => {
        event.preventDefault();
        if (pending || dispatchBlocked || !action || paused || disabled) return;
        const form = event.currentTarget;
        // Native validity carries the same messages (each control sets it from the same rule)
        // and moves focus to the first failing field, opening its tab.
        const nativelyValid = form.checkValidity();
        if (validation.firstInvalid || !nativelyValid) {
          setShowErrors(true);
          if (nativelyValid && validation.firstInvalid) focusField(form, validation.firstInvalid.key);
          return;
        }
        if (context.actionSession) {
          context.actionSession.dispatch(action, context);
          return;
        }
        setFailed(false);
        try {
          const result = context.onAction(action);
          if (isPromiseLike(result)) {
            setPending(true);
            void Promise.resolve(result).then(
              () => setPending(false),
              () => {
                setPending(false);
                setFailed(true);
              },
            );
          }
        } catch {
          setFailed(true);
        }
      }}
    >
      {title ? <h2 id={titleId} className="lp-heading">{title}</h2> : null}
      {component.progress === true ? (
        <FormProgress done={validation.requiredDone} total={validation.requiredTotal} locale={locale} visible={validation.requiredTotal > 0} />
      ) : null}
      <fieldset className="lp-form-fields" disabled={disabled || pending}>
        {renderChildren(component, { ...context, form: feedback })}
        <button
          type="submit"
          className="lp-btn"
          data-incomplete={incomplete ? "true" : undefined}
          aria-describedby={incomplete ? leftId : undefined}
          disabled={submit === "unavailable"}
        >
          {submitLabel}
        </button>
        {incomplete ? <span id={leftId} hidden>{requiredFieldsLeftCopy(left, locale)}</span> : null}
      </fieldset>
      {pending ? <span id={statusId} className="lp-field-hint" role="status">Submitting…</span> : null}
      {failed ? <span id={statusId} className="lp-field-error" role="alert">Submission failed. Try again.</span> : null}
    </form>
  ));
}

function TabsControl({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const generatedId = useId();
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const panelRefs = useRef<(HTMLDivElement | null)[]>([]);
  const childIds = Array.isArray(component.children)
    ? component.children.filter((entry): entry is string => typeof entry === "string")
    : [];
  const labels = resolveStringList(component.labels, context.binding, context.valueFunctions);
  const tabCount = Math.min(childIds.length, labels.length);
  const initialIndex = typeof component.initialIndex === "number"
    && Number.isInteger(component.initialIndex)
    && component.initialIndex >= 0
    && component.initialIndex < tabCount
    ? component.initialIndex
    : 0;
  const [activeIndex, setActiveIndex] = useState(initialIndex);
  const safeIndex = activeIndex < tabCount ? activeIndex : 0;
  const streaming = surfaceIsStreaming(context.state);
  const variant = component.variant === "segmented" ? "segmented" : undefined;

  useEffect(() => {
    if (activeIndex >= tabCount && tabCount > 0) setActiveIndex(0);
  }, [activeIndex, tabCount]);

  const complete = tabCount > 0 && tabCount === childIds.length && tabCount === labels.length;

  const activateAndFocus = (index: number) => {
    if (streaming) return;
    setActiveIndex(index);
    tabRefs.current[index]?.focus();
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (streaming) return;
    let next: number | null = null;
    if (event.key === "ArrowRight") next = (index + 1) % tabCount;
    if (event.key === "ArrowLeft") next = (index - 1 + tabCount) % tabCount;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = tabCount - 1;
    if (next === null) return;
    event.preventDefault();
    activateAndFocus(next);
  };

  return withFallback(component, complete, (
    <section
      className="lp-tabs"
      data-variant={variant}
      aria-label={accessibilityLabel(component, context)}
      onInvalidCapture={(event) => {
        if (!(event.target instanceof HTMLElement)) return;
        const firstInvalid = event.target.closest("form")?.querySelector<HTMLElement>("input:invalid, select:invalid, textarea:invalid") ?? null;
        const index = firstInvalidPanelIndex(panelRefs.current, event.target, firstInvalid);
        if (index !== null) setActiveIndex(index);
      }}
    >
      <div className="lp-tab-list" role="tablist" aria-label={accessibilityLabel(component, context) ?? "Tabs"}>
        {labels.map((label, index) => {
          const selected = index === safeIndex;
          return (
            <button
              key={`${childIds[index]}-${label}`}
              ref={(node) => { tabRefs.current[index] = node; }}
              id={`${generatedId}-tab-${index}`}
              type="button"
              className="lp-tab"
              role="tab"
              aria-selected={selected}
              aria-controls={`${generatedId}-panel-${index}`}
              disabled={streaming}
              tabIndex={selected ? 0 : -1}
              onClick={() => { if (!streaming) setActiveIndex(index); }}
              onKeyDown={(event) => handleKeyDown(event, index)}
            >
              {label}
            </button>
          );
        })}
      </div>
      {childIds.map((childId, index) => {
        const inactive = index !== safeIndex;
        return (
          <div
            key={childId}
            ref={(node) => {
              panelRefs.current[index] = node;
              if (node) node.inert = inactive;
            }}
            id={`${generatedId}-panel-${index}`}
            className="lp-tab-panel"
            data-label={labels[index]}
            role="tabpanel"
            aria-labelledby={`${generatedId}-tab-${index}`}
            hidden={inactive}
          >
            <RenderComponent componentId={childId} context={childContext(context, component.id, undefined, index)} />
          </div>
        );
      })}
    </section>
  ));
}

const popoverPlacements = new Set(["top", "bottom", "start", "end"]);
const popoverTriggerVariants = new Set(["solid", "soft", "outline", "ghost"]);
const popoverTriggerIntents = new Set(["ink", "accent", "ghost", "danger"]);
const popoverTriggerSizes = new Set(["sm", "md", "lg"]);

function PopoverControl({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const generatedId = useId();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const childIds = Array.isArray(component.children)
    ? component.children.filter((entry): entry is string => typeof entry === "string")
    : [];
  const complete = childIds.length === 2;
  const triggerId = childIds[0] ?? "";
  const contentId = childIds[1] ?? "";
  const streaming = surfaceIsStreaming(context.state);
  const [open, setOpen] = useState(false);
  const [panelOffset, setPanelOffset] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const zh = isChineseLanguage(surfaceLanguage(context.state?.rendererHints));
  const placement = typeof component.placement === "string" && popoverPlacements.has(component.placement)
    ? component.placement
    : "bottom";
  const explicitLabel = typeof component.label === "string" && component.label.trim().length > 0
    ? component.label.trim()
    : null;
  const dialogLabel = explicitLabel ?? accessibilityLabel(component, context) ?? (zh ? "详情" : "Details");
  const closeLabel = typeof component.closeLabel === "string" && component.closeLabel.trim().length > 0
    ? component.closeLabel.trim()
    : (zh ? "关闭" : "Close");
  const explicitTriggerVariant = typeof component.triggerVariant === "string" && popoverTriggerVariants.has(component.triggerVariant)
    ? component.triggerVariant
    : undefined;
  const triggerIntent = typeof component.triggerIntent === "string" && popoverTriggerIntents.has(component.triggerIntent)
    ? component.triggerIntent
    : undefined;
  const triggerVariant = explicitTriggerVariant
    ?? (triggerIntent === "danger" ? "outline" : triggerIntent === "ghost" ? "ghost" : triggerIntent ? "solid" : "outline");
  const triggerSize = typeof component.triggerSize === "string" && popoverTriggerSizes.has(component.triggerSize)
    ? component.triggerSize
    : "md";

  useEffect(() => {
    if (streaming && open) setOpen(false);
  }, [open, streaming]);

  useLayoutEffect(() => {
    if (!open) {
      setPanelOffset(null);
      return;
    }
    const updatePosition = () => {
      const wrapper = wrapperRef.current;
      const trigger = triggerRef.current;
      const panel = panelRef.current;
      if (!wrapper || !trigger || !panel || typeof window === "undefined") return;
      const vw = document.documentElement?.clientWidth || window.innerWidth;
      const vh = document.documentElement?.clientHeight || window.innerHeight;
      if (vw <= 0 || vh <= 0) return;
      const margin = 8;
      const gap = 8;
      const wRect = wrapper.getBoundingClientRect();
      const tRect = trigger.getBoundingClientRect();
      const pRect = panel.getBoundingClientRect();
      const maxHeight = Math.max(120, vh - margin * 2);
      const pWidth = Math.min(pRect.width, Math.max(120, vw - margin * 2));
      const pHeight = Math.min(pRect.height, maxHeight);
      const rtl = typeof window.getComputedStyle === "function" && window.getComputedStyle(wrapper).direction === "rtl";

      const placeCoords = (side: string): { x: number; y: number } => {
        if (side === "top") return { x: rtl ? tRect.right - pWidth : tRect.left, y: tRect.top - gap - pHeight };
        if (side === "bottom") return { x: rtl ? tRect.right - pWidth : tRect.left, y: tRect.bottom + gap };
        const isLeft = (side === "start" && !rtl) || (side === "end" && rtl);
        return { x: isLeft ? tRect.left - gap - pWidth : tRect.right + gap, y: tRect.top };
      };
      const fits = (coords: { x: number; y: number }) =>
        coords.x >= margin && coords.x + pWidth <= vw - margin && coords.y >= margin && coords.y + pHeight <= vh - margin;

      const fallbacks: Record<string, string[]> = {
        start: ["start", "end", "bottom", "top"],
        end: ["end", "start", "bottom", "top"],
        top: ["top", "bottom", "end", "start"],
        bottom: ["bottom", "top", "end", "start"],
      };
      const order = fallbacks[placement] ?? fallbacks.bottom;
      let chosen = placeCoords(order[0]);
      for (const side of order) {
        const candidate = placeCoords(side);
        if (fits(candidate)) {
          chosen = candidate;
          break;
        }
      }
      // If horizontal placement still overflows both sides (e.g. 320px viewport), prefer vertical below/above before clamping.
      if ((placement === "start" || placement === "end") && (chosen.x < margin || chosen.x + pWidth > vw - margin)) {
        const below = placeCoords("bottom");
        const above = placeCoords("top");
        chosen = below.y + pHeight <= vh - margin || below.y >= above.y ? below : above;
      }
      const clampedX = Math.max(margin, Math.min(chosen.x, Math.max(margin, vw - pWidth - margin)));
      const clampedY = Math.max(margin, Math.min(chosen.y, Math.max(margin, vh - pHeight - margin)));
      setPanelOffset({
        left: Math.round(clampedX - wRect.left),
        top: Math.round(clampedY - wRect.top),
        maxHeight: Math.floor(maxHeight),
      });
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open, placement]);

  useEffect(() => {
    if (!open) return;
    panelRef.current?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      const wrapper = wrapperRef.current;
      if (!wrapper) return;
      const path = typeof event.composedPath === "function" ? event.composedPath() : [];
      if (path.includes(wrapper) || (event.target instanceof Node && wrapper.contains(event.target))) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const closeAndReturnFocus = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  const panelId = `${generatedId}-popover-panel`;
  const resolvedIntent = triggerIntent ?? (triggerVariant === "solid" ? "accent" : triggerVariant === "ghost" ? "ghost" : "ink");
  const triggerClasses = [
    "lp-btn",
    "lp-popover-trigger",
    resolvedIntent,
    triggerVariant === "outline" ? "outline" : triggerVariant === "soft" ? "soft" : "",
    triggerSize !== "md" ? `lp-btn-${triggerSize}` : "",
  ].filter(Boolean).join(" ");

  return withFallback(component, complete, (
    <div ref={wrapperRef} className="lp-popover" data-open={open ? "true" : "false"} data-placement={placement}>
      <button
        ref={triggerRef}
        type="button"
        className={triggerClasses}
        data-variant={triggerVariant}
        data-intent={resolvedIntent}
        data-size={triggerSize}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={streaming}
        onClick={() => {
          if (streaming) return;
          setOpen((previous) => !previous);
        }}
      >
        <span className="lp-popover-trigger-body">
          <RenderComponent componentId={triggerId} context={childContext(context, component.id, undefined, 0)} />
        </span>
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-modal="false"
          aria-label={dialogLabel}
          tabIndex={-1}
          className="lp-popover-panel"
          data-placement={placement}
          style={panelOffset ? { left: `${panelOffset.left}px`, top: `${panelOffset.top}px`, right: "auto", bottom: "auto", margin: 0, maxHeight: `${panelOffset.maxHeight}px` } : undefined}
        >
          <div className="lp-popover-header">
            {explicitLabel ? <span className="lp-popover-title">{explicitLabel}</span> : <span />}
            <button
              type="button"
              className="lp-popover-close"
              aria-label={closeLabel}
              onClick={closeAndReturnFocus}
            >
              <LucideIcon name="x" size="sm" decorative />
            </button>
          </div>
          <div className="lp-popover-body">
            <RenderComponent componentId={contentId} context={childContext(context, component.id, undefined, 1)} />
          </div>
        </div>
      ) : null}
    </div>
  ));
}

export const renderSelect: ComponentRenderer = (component, context) => <SelectControl component={component} context={context} />;
export const renderCheckbox: ComponentRenderer = (component, context) => <CheckboxControl component={component} context={context} />;
export const renderChoiceGroup: ComponentRenderer = (component, context) => <ChoiceGroup component={component} context={context} />;
export const renderSlider: ComponentRenderer = (component, context) => <SliderControl component={component} context={context} />;
export const renderForm: ComponentRenderer = (component, context) => <FormControl component={component} context={context} />;
export const renderTabs: ComponentRenderer = (component, context) => <TabsControl component={component} context={context} />;
export const renderPopover: ComponentRenderer = (component, context) => <PopoverControl component={component} context={context} />;

