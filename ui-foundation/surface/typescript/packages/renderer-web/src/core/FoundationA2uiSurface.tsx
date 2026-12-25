import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, ReactNode } from "react";
import { rendererStylePacks, type RendererMode } from "./theme.ts";
import { appearanceCssVariables, appearanceDataAttributes, printCssVariables } from "./appearance/css.ts";
import { themePresets } from "./appearance/presets.generated.ts";
import type { Theme } from "./appearance/theme.ts";
import { useAppearanceResult } from "./appearance/react.tsx";
import { createCalculationSession } from "../controls/calculations.ts";
import { calculationSnapshotFor } from "../controls/calculationPublisher.ts";
import { rendererCapabilities } from "./foundation.ts";
import { readBindingPointer, resolveBoolean, resolvePointerIn, resolveRecordList, resolveValue, type BindingContext, type ValueFunction } from "./binding.ts";
import { isChildTemplate } from "./messages.ts";
import { parsePointer, readPointer } from "./pointer.ts";
import { aegisInstanceKey, MAX_ANSWER_AEGIS_BLOCKS } from "../answer/answerComponents.tsx";
import type { A2uiSurfaceState } from "./state.ts";
import type { SurfaceStream } from "../answer/surfaceStream.ts";
import { calculationInputErrors, createInputDraft, discardStaleDrafts, reconcileInputDrafts, type DraftConflict, type InputDraft } from "../controls/inputDrafts.ts";
import { applyLocalOverrides, draftsAfterLocalWrite, overridesAfterEdit } from "../controls/localWrites.ts";
import { isChineseLanguage, surfaceLanguage } from "../controls/fieldMessages.ts";
import { formatAspectRatio, type PageFormatSpec } from "../page/pageFormat.ts";
import { foundationRendererRegistry, RenderComponent } from "./registry.tsx";
import { useHostComponentRegistry, type HostComponentErrorHandler, type HostComponentRenderers } from "./hostComponents.ts";
import { locateComponentIn, surfaceAnchorPrefix, type A2uiSurfaceHandle } from "../report/locate.ts";
import { createSurfaceMotion } from "./surfaceMotion.ts";
import { actionRevisionOf, createActionSession, surfaceIsStreaming, type A2uiActionHandler } from "../controls/actionDispatch.ts";
import { ActionFeedback } from "../controls/ActionFeedback.tsx";
import type {
  A2uiInputChangeHandler,
  AegisBlockRenderer,
  LayoutRenderMode,
  MapAdapterRenderer,
  RenderContext,
  RendererRegistry,
  ResolvedAction,
  SaveFileHandler,
  SurfaceImageLoader,
} from "./context.ts";

export type A2uiSurfaceProps = {
  /** The folded surface to draw. Give this or `stream`. */
  state?: A2uiSurfaceState | null;
  /**
   * A surface the Host keeps current with a snapshot and then only updates (`createSurfaceStream`).
   * Draws each applied revision and nothing before the first snapshot; `state` is then unused.
   */
  stream?: SurfaceStream;
  /**
   * Draw this surface with a preset theme (`themePresets`), overriding the surrounding
   * `LittlePressAppearance`; used by the playground picker. Unknown names are ignored.
   */
  pack?: string;
  /** The preset names `pack` may choose from in this composition root. */
  stylePacks?: readonly string[];
  /** Overrides the surrounding colour mode for this surface. `system` follows prefers-color-scheme. */
  mode?: RendererMode;
  /**
   * How the N2 layout containers materialize: "print" is the fixed typeset
   * page, "flow" one scrolling column. Defaults to what the compiled page
   * says about itself (`pageScrollable: false` -> print).
   */
  layout?: LayoutRenderMode;
  /** Host chrome override. The compiled hint is used when this is omitted. */
  frame?: "card" | "none";
  /** Host override for authored section rules. */
  sectionDividers?: "none" | "subtle" | "strong";
  /** Host override for separators between repeated rows. */
  itemDividers?: "none" | "inset" | "full";
  /** Host routing, execution and optional original-operation queries. */
  actionHandler?: A2uiActionHandler;
  /** Receives controlled field changes; final submission uses actionHandler. */
  onInputChange?: A2uiInputChangeHandler;
  valueFunctions?: Readonly<Record<string, ValueFunction>>;
  /** Optional component extension. Foundation remains the default registry. */
  registry?: RendererRegistry;
  /**
   * Native renderers for the Host's declared `host:<org>.<name>` components. A node without
   * one draws its compiled `fallback` text. Names outside `host:<org>.<name>` are skipped and
   * logged; a name already in the registry throws. An inline map is fine: it does not remount.
   */
  hostComponents?: HostComponentRenderers;
  /** Told when a Host renderer throws. The node shows its fallback until its props change. */
  onHostComponentError?: HostComponentErrorHandler;
  /** Optional Host renderer for inline `LPAegisBlock_Default` blocks (keeps Aegis optional). */
  renderAegisBlock?: AegisBlockRenderer;
  /**
   * Optional Host save for `LPDownload_Default` buttons (a native share sheet, cloud storage).
   * Without it the browser downloads the file through a Blob URL.
   */
  saveFile?: SaveFileHandler;
  /** Host-supplied preloaded images keyed by exact HTTPS URL (used in both live and replay). */
  images?: Readonly<Record<string, string>>;
  /** Optional Host image loader invoked only after streaming completes; omitted in replay. */
  imageLoader?: SurfaceImageLoader;
  /** Optional Host map adapter for `LPMap_Default` blocks (SDK binds no map vendor or API key). */
  renderMap?: MapAdapterRenderer;
  /** Optional extension-owned presentation metadata keyed by component name. */
  componentMetadata?: Readonly<Record<string, { printMode?: string }>>;
  className?: string;
};

const noopAction = () => {};
export function collectAdmittedAegisBlockIds(
  state: A2uiSurfaceState | null,
  binding: BindingContext,
  valueFunctions?: Readonly<Record<string, ValueFunction>>,
): Set<string> {
  const admitted = new Set<string>();
  if (!state?.rootComponentId || state.deleted) return admitted;
  const visit = (id: string, ancestors: readonly string[], currentBinding: BindingContext, renderPath: string) => {
    if (admitted.size >= MAX_ANSWER_AEGIS_BLOCKS || ancestors.includes(id) || ancestors.length >= 32) return;
    const comp = state.components[id];
    if (!comp) return;
    if (comp.visible !== undefined && resolveBoolean(comp.visible, currentBinding, valueFunctions) === false) return;
    if (comp.component === "lp.aegis-block" || comp.component === "LPAegisBlock_Default") {
      admitted.add(aegisInstanceKey(comp.id, renderPath));
      return;
    }
    const next = [...ancestors, id];
    if (Array.isArray(comp.children)) {
      const childIds = comp.children.filter((childId): childId is string => typeof childId === "string");
      for (let index = 0; index < childIds.length && admitted.size < MAX_ANSWER_AEGIS_BLOCKS; index++) {
        visit(childIds[index], next, currentBinding, `${renderPath}/${index}`);
      }
    } else if (isChildTemplate(comp.children)) {
      const resolved = resolveValue(comp.children, currentBinding, valueFunctions);
      const list = Array.isArray(resolved)
        ? resolved
        : resolveRecordList({ path: comp.children.path }, currentBinding, valueFunctions);
      const basePointer = readBindingPointer({ path: comp.children.path }, currentBinding);
      for (let index = 0; index < list.length && admitted.size < MAX_ANSWER_AEGIS_BLOCKS; index++) {
        const itemPointer = basePointer ? `${basePointer}/${index}` : null;
        visit(comp.children.componentId, next, { ...currentBinding, itemPointer }, `${renderPath}/${index}`);
      }
    }
    if (typeof comp.child === "string") {
      visit(comp.child, next, currentBinding, `${renderPath}/child`);
    }
  };
  visit(state.rootComponentId, [], binding, "root");
  return admitted;
}
const noSubscription = () => () => {};
const noopInputChange: A2uiInputChangeHandler = () => {};

// The same status region reports the pause and then, hidden, the discard, so the change is announced.
function StaleDraftStatus({ chinese, paused, onDiscard }: { chinese: boolean; paused: boolean; onDiscard: () => void }) {
  const discarded = chinese ? "已放弃你的修改。" : "Your changes were discarded.";
  return (
    <div className={paused ? "lp-draft-status" : undefined}>
      <p className={paused ? "lp-field-error" : "lp-visually-hidden"} role="status">{!paused ? discarded : chinese
        ? "你的修改已保留。字段或选项暂时不可用，相关提交已暂停。请选择可用的选项或数值、清除非必填项的选择、放弃修改，或等待字段恢复。"
        : "Your edits are kept. Related submissions are paused while fields or options are unavailable. Choose an available option or value, clear an optional selection, discard your changes, or wait for the field to return."}</p>
      {paused ? <button type="button" className="lp-btn ghost" onClick={onDiscard}>{chinese ? "放弃我的修改" : "Discard my changes"}</button> : null}
    </div>
  );
}

const marked = (root: HTMLElement, attribute: string, value: string | null) =>
  [...root.querySelectorAll<HTMLElement>(`[${attribute}]`)].find(node => node.getAttribute(attribute) === value);

/**
 * Where focus may go after a discard removes the button that had it, in order: each restored
 * field that can take it, then the submit button of that field's form, which the discard
 * released. Fields and forms are found by draft identity; a `fieldId` is unique only within
 * its form.
 */
function discardFocusCandidates(root: HTMLElement, conflicts: readonly DraftConflict[]): HTMLElement[] {
  return conflicts.flatMap(conflict => [
    marked(root, "data-a2ui-field", conflict.key)?.querySelector<HTMLElement>(":is(input, select, textarea):not(:disabled)"),
    marked(root, "data-a2ui-form", conflict.formKey)?.closest("form")?.querySelector<HTMLElement>('button[type="submit"]:not(:disabled)'),
  ]).filter((node): node is HTMLElement => node != null);
}

function SurfaceNotice({ title, detail }: { title: string; detail: string }) {
  return (
    <section className="a2ui-surface-notice">
      <p className="lp-kicker default">{title}</p>
      <p className="lp-body">{detail}</p>
    </section>
  );
}

/**
 * The A2UI v1.0 surface renderer.
 *
 * Takes the folded state (not raw messages) so the caller owns the message
 * history and partial updates re-render exactly the branch that changed.
 * A `ref` receives an `A2uiSurfaceHandle` for moving the reader to a heading.
 */
export const A2uiSurface = forwardRef<A2uiSurfaceHandle, A2uiSurfaceProps>(function A2uiSurface({
  state: givenState = null,
  stream,
  pack,
  stylePacks,
  mode,
  layout,
  frame,
  sectionDividers,
  itemDividers,
  actionHandler,
  onInputChange,
  valueFunctions,
  registry,
  hostComponents,
  onHostComponentError,
  renderAegisBlock,
  saveFile,
  images,
  imageLoader,
  renderMap,
  componentMetadata,
  className,
}, ref) {
  const readStream = () => stream?.getState() ?? null;
  const streamed = useSyncExternalStore(stream?.subscribe ?? noSubscription, readStream, readStream);
  const state = stream ? streamed : givenState;
  const surfaceId = state?.surfaceId ?? null;
  const requestHandler = useRef(actionHandler);
  requestHandler.current = actionHandler;
  const [, refreshActions] = useState(0);
  // While a whole answer streams, each bundle replaces blocks in place: the same answer keeps
  // its action session, so a link's pending or failed state survives the next replacement.
  // Once the answer says it is done, a new bundle is a new revision as before.
  const streamingRevision = useRef<{ surfaceId: string | null; revision: string; streaming: boolean } | null>(null);
  const actionRevision = useMemo(() => {
    const previous = streamingRevision.current;
    const revision = previous && previous.streaming && previous.surfaceId === surfaceId && state
      ? previous.revision
      : actionRevisionOf(state);
    streamingRevision.current = { surfaceId, revision, streaming: surfaceIsStreaming(state) };
    return revision;
  }, [state, surfaceId]);
  const actionSession = useMemo(() => createActionSession(() => requestHandler.current,
    () => refreshActions(value => value + 1)), [actionRevision]);
  useLayoutEffect(() => {
    actionSession.activate();
    return () => actionSession.dispose();
  }, [actionSession]);
  const anchorPrefix = surfaceAnchorPrefix(useId());
  const rootRef = useRef<HTMLDivElement | null>(null);
  useImperativeHandle(ref, () => ({
    locateComponent: (componentId, options) => locateComponentIn(rootRef.current, anchorPrefix, componentId, options),
  }), [anchorPrefix]);
  const [inputDrafts, setInputDrafts] = useState<{
    surfaceId: string | null;
    values: Readonly<Record<string, InputDraft>>;
  }>({ surfaceId, values: {} });
  const activeInputDrafts = inputDrafts.surfaceId === surfaceId ? inputDrafts.values : {};
  const [localOverrides, setLocalOverrides] = useState<{
    surfaceId: string | null;
    values: Readonly<Record<string, unknown>>;
  }>({ surfaceId, values: {} });
  const activeLocalOverrides = localOverrides.surfaceId === surfaceId ? localOverrides.values : {};
  const reconciled = useMemo(
    () => reconcileInputDrafts(state, activeInputDrafts, valueFunctions),
    [activeInputDrafts, state, valueFunctions],
  );
  // Drafts and overrides never overlap (each write clears the other, see localWrites.ts), so the
  // order they are applied in does not decide what wins: the last write does.
  const effectiveDataModel = useMemo(
    () => applyLocalOverrides(reconciled.dataModel, activeLocalOverrides),
    [reconciled.dataModel, activeLocalOverrides],
  );
  const clearDraftsAt = useCallback((path: string) => {
    setInputDrafts((current) => {
      if (current.surfaceId !== surfaceId) return current;
      const values = draftsAfterLocalWrite(current.values, path);
      return values === current.values ? current : { surfaceId, values };
    });
  }, [surfaceId]);
  const handleLocalAction = useCallback((action: ResolvedAction): boolean => {
    if (surfaceIsStreaming(state)) return true;
    if (action.name === "toggleLocalFlag") {
      const path = typeof action.payload.path === "string" ? action.payload.path : null;
      if (!path || !path.startsWith("/data/") || parsePointer(path) === null) return true;
      setLocalOverrides((current) => {
        const values = current.surfaceId === surfaceId ? current.values : {};
        const currentValue = Object.hasOwn(values, path)
          ? values[path]
          : readPointer(reconciled.dataModel, path);
        return { surfaceId, values: { ...values, [path]: !(currentValue === true) } };
      });
      clearDraftsAt(path);
      return true;
    }
    if (action.name === "setValue") {
      const path = typeof action.payload.path === "string" ? action.payload.path : null;
      const value = action.payload.value;
      const isScalar = value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
      if (!path || !path.startsWith("/data/") || parsePointer(path) === null || !isScalar) return true;
      setLocalOverrides((current) => {
        const values = current.surfaceId === surfaceId ? current.values : {};
        return { surfaceId, values: { ...values, [path]: value } };
      });
      clearDraftsAt(path);
      return true;
    }
    if (action.name === "copyText") {
      const copy = typeof action.payload.text === "string" ? action.payload.text : null;
      if (copy !== null && copy.length > 0) {
        void globalThis.navigator?.clipboard?.writeText(copy).catch(() => {});
      }
      return true;
    }
    return false;
  }, [clearDraftsAt, reconciled.dataModel, state, surfaceId]);
  const binding = useMemo(() => {
    const base = { dataModel: effectiveDataModel, itemPointer: null };
    const errors = state ? calculationInputErrors(state, effectiveDataModel, reconciled.blockedInputPaths, valueFunctions) : new Map();
    return { ...base, calculations: createCalculationSession((path, itemPointer) => {
      const current = { ...base, itemPointer };
      const absolute = readBindingPointer({ path }, current);
      if (!absolute || (absolute !== "/data" && !absolute.startsWith("/data/"))) return { error: { kind: "calculation-error", code: "invalid_calculation" } };
      const error = errors.get(absolute);
      return error ? { error } : { value: resolvePointerIn(current, path) };
    }) };
  }, [state, effectiveDataModel, reconciled.blockedInputPaths, valueFunctions]);
  const admittedAegisBlockIds = useMemo(
    () => collectAdmittedAegisBlockIds(state, binding, valueFunctions),
    [state, binding, valueFunctions],
  );
  const [renderedCalculations, setRenderedCalculations] = useState({ surfaceId, snapshot: "[]" });
  const calculationSnapshot = renderedCalculations.surfaceId === surfaceId ? renderedCalculations.snapshot : "[]";
  // Compare *before* calling the setter. Doing the equality check inside the updater is not
  // the same thing: React 18 keeps an equal updater queued and can replay it against an older
  // base state, which then schedules another commit - the loop that made typing in a surface
  // with calculations take the page down.
  const publishedCalculation = useRef({ surfaceId, snapshot: "[]" });
  publishedCalculation.current = renderedCalculations;
  const publishCalculations = useCallback((snapshot: string) => {
    const previous = publishedCalculation.current;
    const next = calculationSnapshotFor(previous, surfaceId, snapshot);
    if (next === previous) return;
    publishedCalculation.current = next;
    setRenderedCalculations(next);
  }, [surfaceId]);
  // Read the committed view so orphan components, inactive tabs and repeated rows follow
  // the same visibility and binding context as the content being announced.
  const captureCalculations = useCallback(() => {
    const root = rootRef.current;
    if (!root) { publishCalculations("[]"); return; }
    const values = [...root.querySelectorAll<HTMLElement>("[data-calculation-announcement]")]
      .filter(element => !element.closest('[hidden], [inert], [aria-hidden="true"]')
        && element.getClientRects().length > 0 && getComputedStyle(element).visibility !== "hidden")
      .map(element => [element.dataset.calculationIdentity!, element.dataset.calculationAnnouncement!, element.dataset.calculationFailure ?? null]);
    publishCalculations(JSON.stringify(values));
  }, [publishCalculations]);
  // After every commit, so the announcement revision moves synchronously: a Host that
  // pauses timers must still get the paused-editing behaviour the tests describe.
  useLayoutEffect(() => { captureCalculations(); });
  // Once per surface, for DOM changes React did not commit such as a `hidden` attribute
  // the Host toggles. The callback already receives one batch per task.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const observer = new MutationObserver(captureCalculations);
    observer.observe(root, { subtree: true, childList: true, attributes: true });
    return () => observer.disconnect();
  }, [captureCalculations, surfaceId]);
  const calculationErrors = [...new Set((JSON.parse(calculationSnapshot) as [string, string, string | null][])
    .map(([, , error]) => error).filter((error): error is string => Boolean(error)))];
  const calculationRevision = useMemo(() => ({ surfaceId, snapshot: calculationSnapshot }), [surfaceId, calculationSnapshot]);
  const announcedCalculations = useRef<{ surfaceId: string | null; values: Map<string, string> } | null>(null);
  const [calculationAnnouncement, setCalculationAnnouncement] = useState({ revision: calculationRevision, text: "" });
  useEffect(() => {
    const values = new Map<string, string>(JSON.parse(calculationRevision.snapshot));
    const previous = announcedCalculations.current;
    if (!previous || previous.surfaceId !== calculationRevision.surfaceId) {
      announcedCalculations.current = { surfaceId: calculationRevision.surfaceId, values };
      setCalculationAnnouncement({ revision: calculationRevision, text: "" });
      return;
    }
    // The first committed view is the baseline, not an unsolicited announcement.
    if (previous.values.size === 0) {
      announcedCalculations.current = { surfaceId: calculationRevision.surfaceId, values };
      return;
    }
    const changed = [...values].filter(([id, value]) => previous.values.get(id) !== value).map(([, value]) => value);
    if (changed.length === 0) {
      announcedCalculations.current = { surfaceId: calculationRevision.surfaceId, values };
      return;
    }
    const timer = setTimeout(() => {
      announcedCalculations.current = { surfaceId: calculationRevision.surfaceId, values };
      setCalculationAnnouncement({ revision: calculationRevision, text: [...new Set(changed)].join(". ") });
    }, 400);
    return () => clearTimeout(timer);
  }, [calculationRevision]);
  const notifiedConflicts = useRef(new Set<string>());
  useEffect(() => {
    const active = new Set(reconciled.conflicts.map(conflict => conflict.key));
    for (const conflict of reconciled.conflicts) {
      const notification = JSON.stringify([surfaceId, conflict.key]);
      if (notifiedConflicts.current.has(notification)) continue;
      notifiedConflicts.current.add(notification);
      (onInputChange ?? noopInputChange)({...conflict.change, valid:false, errorCode:"draft_unavailable"});
    }
    for (const notification of notifiedConflicts.current) {
      const [previousSurface,key] = JSON.parse(notification) as [string | null,string];
      if (previousSurface !== surfaceId || !active.has(key)) notifiedConflicts.current.delete(notification);
    }
  }, [reconciled.conflicts, onInputChange, surfaceId]);
  // The surface whose stale edits the user discarded, until their next edit.
  const [discardedSurface, setDiscardedSurface] = useState<string | null | undefined>(undefined);
  const handleInputChange = useCallback<A2uiInputChangeHandler>((change) => {
    const draft = state ? createInputDraft(state,change,valueFunctions) : null;
    if (!draft) return;
    setDiscardedSurface(undefined);
    // The user's edit replaces whatever a local action wrote at this field's path.
    setLocalOverrides((current) => {
      if (current.surfaceId !== change.surfaceId) return current;
      const values = overridesAfterEdit(current.values, draft.change.path);
      return values === current.values ? current : { surfaceId: current.surfaceId, values };
    });
    const key = draft.key;
    setInputDrafts((current) => {
      const values = current.surfaceId === change.surfaceId ? current.values : {};
      const currentValue = values[key]?.change.value;
      const nextValue = change.value;
      const unchanged = Array.isArray(currentValue) && Array.isArray(nextValue)
        ? currentValue.length === nextValue.length && currentValue.every((entry, index) => entry === nextValue[index])
        : currentValue === nextValue;
      return unchanged ? current : {surfaceId:change.surfaceId, values:{...values,[key]:draft}};
    });
    (onInputChange ?? noopInputChange)(change);
  }, [onInputChange, state, valueFunctions]);
  const submissionBlocked = reconciled.conflicts.length > 0;
  const discarded = !submissionBlocked && discardedSurface === surfaceId;
  const discardStale = useCallback(() => {
    const conflicts = reconciled.conflicts;
    setInputDrafts((current) => ({surfaceId:current.surfaceId, values:discardStaleDrafts(current.values,conflicts)}));
    setDiscardedSurface(surfaceId);
    const root = rootRef.current;
    requestAnimationFrame(() => {
      if (!root) return;
      // focus() silently does nothing on an element that is hidden or inert, so check it took.
      const focused = () => (root.getRootNode() as Document | ShadowRoot).activeElement;
      for (const candidate of discardFocusCandidates(root,conflicts)) {
        candidate.focus();
        if (focused() === candidate) return;
      }
      // Nothing restored can take focus: keep it in the surface rather than on the page body.
      root.tabIndex = -1;
      root.addEventListener("blur", () => root.removeAttribute("tabindex"), {once:true});
      root.focus();
    });
  }, [reconciled.conflicts, surfaceId]);

  // Appearance comes from the Host (LittlePressAppearance and these props), never from the message.
  const activeStylePacks = stylePacks ?? rendererStylePacks;
  const presetTheme = pack !== undefined && activeStylePacks.includes(pack) && Object.hasOwn(themePresets, pack)
    ? themePresets[pack as keyof typeof themePresets] as Theme
    : undefined;
  const appearanceResult = useAppearanceResult({ theme: presetTheme, colorMode: mode });
  const appearance = appearanceResult.resolved;
  const appearanceStyle = useMemo(
    () => ({ ...appearanceCssVariables(appearanceResult.resolved), ...printCssVariables(appearanceResult) }) as CSSProperties,
    [appearanceResult],
  );
  const composedRegistry = useHostComponentRegistry(registry ?? foundationRendererRegistry, hostComponents, onHostComponentError);
  const shellAppearance = { ...appearanceDataAttributes(appearance), "data-pack": appearance.themeId, style: appearanceStyle };
  const hintedFrame = state?.rendererHints.frame;
  const hintedSectionDividers = state?.rendererHints.sectionDividers;
  const hintedItemDividers = state?.rendererHints.itemDividers;
  const resolvedFrame = frame ?? (hintedFrame === "card" || hintedFrame === "none" ? hintedFrame : "none");
  const resolvedSectionDividers = sectionDividers ?? (
    hintedSectionDividers === "none" || hintedSectionDividers === "strong" ? hintedSectionDividers : "subtle"
  );
  const resolvedItemDividers = itemDividers ?? (
    hintedItemDividers === "none" || hintedItemDividers === "full" ? hintedItemDividers : "inset"
  );

  // Print rendering only engages when the surface actually IS a compiled page.
  const rootComponent = state?.rootComponentId ? state.components[state.rootComponentId] : undefined;
  const isLayoutPageRoot = rootComponent?.component === "LayoutPage_Default";
  const resolvedLayout: LayoutRenderMode =
    layout ?? (isLayoutPageRoot && rootComponent?.pageScrollable === false ? "print" : "flow");
  const printActive = resolvedLayout === "print" && isLayoutPageRoot;

  const motion = useRef<ReturnType<typeof createSurfaceMotion> | null>(null);
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const controller = createSurfaceMotion(root);
    motion.current = controller;
    return () => { controller.dispose(); motion.current = null; };
  }, [surfaceId, Boolean(state?.rootComponentId), state?.deleted]);
  useLayoutEffect(() => {
    motion.current?.update(!printActive);
  }, [state, surfaceId, printActive]);

  const shellClassName = `a2ui-surface pv ${printActive ? "a2ui-surface-print " : ""}${className ?? ""}`.trim();

  if (!state || !state.surfaceId) {
    if (stream) return null;
    return (
      <div className={shellClassName} {...shellAppearance}>
        <SurfaceNotice
          title="No surface"
          detail="This bundle carries no A2UI createSurface message. Generate once to render a surface."
        />
      </div>
    );
  }

  if (state.deleted) {
    return (
      <div className={shellClassName} {...shellAppearance} data-surface-id={state.surfaceId}>
        <SurfaceNotice title="Surface deleted" detail={`deleteSurface removed "${state.surfaceId}" from the runtime.`} />
      </div>
    );
  }

  if (!state.rootComponentId) {
    return (
      <div className={shellClassName} {...shellAppearance} data-surface-id={state.surfaceId}>
        <SurfaceNotice title="Empty surface" detail="createSurface arrived without any components." />
      </div>
    );
  }

  const requiredCapabilities = state.rendererHints.requiredCapabilities;
  if (requiredCapabilities !== undefined && (!Array.isArray(requiredCapabilities)
    || requiredCapabilities.some(capability => !rendererCapabilities.includes(capability)))) {
    return <div className={shellClassName} {...shellAppearance}>
      <SurfaceNotice title="Client update required" detail="This content requires an interaction capability that this renderer does not support. Open it in an updated client." />
    </div>;
  }

  const context: RenderContext = {
    state,
    registry: composedRegistry,
    componentMetadata,
    binding,
    valueFunctions,
    onAction: noopAction,
    onLocalAction: handleLocalAction,
    renderAegisBlock,
    saveFile,
    images,
    imageLoader,
    renderMap,
    admittedAegisBlockIds,
    actionSession,
    blockedInputPaths:reconciled.blockedInputPaths,
    blockedFormKeys:reconciled.blockedFormKeys,
    onInputChange: handleInputChange,
    layout: printActive ? "print" : "flow",
    depth: 0,
    ancestors: [],
    renderPath: "root",
    anchorPrefix,
  };

  return (
    <div
      ref={rootRef}
      className={shellClassName}
      {...shellAppearance}
      lang={surfaceLanguage(state.rendererHints)}
      data-surface-id={state.surfaceId}
      data-surface-type={typeof state.rendererHints.surfaceType === "string" ? state.rendererHints.surfaceType : undefined}
      data-footprint={typeof state.rendererHints.footprint === "string" ? state.rendererHints.footprint : undefined}
      data-widget-state={typeof state.rendererHints.widgetState === "string" ? state.rendererHints.widgetState : undefined}
      data-recipe={typeof state.rendererHints.recipe === "string" ? state.rendererHints.recipe : undefined}
      data-frame={resolvedFrame}
      data-section-dividers={resolvedSectionDividers}
      data-item-dividers={resolvedItemDividers}
    >
      {submissionBlocked || discarded ? <StaleDraftStatus chinese={isChineseLanguage(surfaceLanguage(state.rendererHints))} paused={submissionBlocked} onDiscard={discardStale} /> : null}
      {calculationSnapshot !== "[]" ? <p className="lp-visually-hidden" role="status" aria-atomic="true">{calculationAnnouncement.revision === calculationRevision ? calculationAnnouncement.text : ""}</p> : null}
      <RenderComponent key={state.surfaceId} componentId={state.rootComponentId} context={context} />
      <ActionFeedback context={context} scope="surface" />
      {calculationErrors.map(error => <p key={error} className="lp-field-error" data-calculation-summary="true">{error}</p>)}
    </div>
  );
});

export type A2uiPageFrameProps = {
  pageFormat: PageFormatSpec | null;
  children: ReactNode;
  /** Set when the frame shows a trim the current surface was not compiled for. */
  isUncompiledTrim?: boolean;
};

/**
 * Fixed-ratio page frame. A scrollable format keeps one scrolling surface at
 * the trim aspect ratio; a non-scrollable format (every print trim) clips at
 * the page edge and shows an overflow badge instead — a fixed page that
 * pretends to scroll is lying about what fits.
 */
export function A2uiPageFrame({ pageFormat, children, isUncompiledTrim = false }: A2uiPageFrameProps) {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  const clips = pageFormat ? !pageFormat.pageScrollable : false;

  useEffect(() => {
    const node = contentRef.current;
    if (!node || !clips) {
      setOverflows(false);
      return;
    }
    const measure = () => {
      // A print-true page manages its own fit: slots clip and report overset
      // individually, and the zoomed page always matches the frame height bar
      // sub-pixel rounding — a page-level badge here would only ever be noise.
      if (node.querySelector(".a2ui-print-page")) {
        setOverflows(false);
        return;
      }
      setOverflows(node.scrollHeight > node.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [clips, children]);

  if (!pageFormat) return <>{children}</>;

  return (
    <div className="a2ui-page-frame">
      <div
        className={`a2ui-page a2ui-page-${pageFormat.orientation}`}
        style={{ aspectRatio: `${pageFormat.aspectWidth} / ${pageFormat.aspectHeight}` }}
        data-page-scrollable={pageFormat.pageScrollable ? "true" : "false"}
      >
        <div ref={contentRef} className={clips ? "a2ui-page-clip" : "a2ui-page-scroll"}>
          {children}
        </div>
        {clips && overflows ? (
          <p className="a2ui-page-overflow-badge" role="status">
            Overflows the fixed page — content below the trim edge is cut
          </p>
        ) : null}
      </div>
      <p className="a2ui-page-caption">
        {pageFormat.preset} · {pageFormat.orientation} · {formatAspectRatio(pageFormat)} · {pageFormat.spreadPolicy}
        {clips ? " · fixed page" : ""}
        {isUncompiledTrim ? " · trim preview, not compiled yet" : ""}
      </p>
    </div>
  );
}
