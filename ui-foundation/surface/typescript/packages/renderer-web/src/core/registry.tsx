import { ActionFeedback } from "../controls/ActionFeedback.tsx";
import { actionScope } from "../controls/actionDispatch.ts";
import { isRecord, type A2uiComponent } from "./messages.ts";
import { resolveBoolean, resolveValue } from "./binding.ts";
import { legacyFoundationComponentAliases } from "./catalog.ts";
import { isHostComponentName, renderComponentFallback } from "./hostComponents.ts";
import {
  renderAegisBlock,
  renderBlockquote,
  renderCodeBlock,
  renderList,
  renderListItem,
  renderMath,
  renderRichText,
  renderTable,
} from "../answer/answerComponents.tsx";
import { renderDownload } from "../answer/download.tsx";
import { renderMap } from "../answer/mapComponent.tsx";
import {
  maxRenderDepth,
  readFallback,
  resolveAction,
  type ComponentRenderer,
  type RenderContext,
  type RendererRegistry,
} from "./context.ts";
import {
  renderActionRow,
  renderAdContainer,
  renderAsyncState,
  renderAvatar,
  renderButton,
  renderCard,
  renderChartElements,
  renderChildren,
  renderChip,
  renderDivider,
  renderFlow,
  renderGrid,
  renderIcon,
  renderImage,
  renderKicker,
  renderListRow,
  renderMediaFrame,
  renderMetaRow,
  renderPager,
  renderProgress,
  renderStack,
  renderStat,
  renderText,
} from "./baseComponents.tsx";
import {
  renderCheckbox,
  renderChoiceGroup,
  renderForm,
  renderInputField,
  renderPopover,
  renderSelect,
  renderSlider,
  renderTabs,
} from "../controls/formComponents.tsx";
import {
  renderLayoutGrid,
  renderLayoutPage,
  renderLayoutSlot,
} from "../page/layoutComponents.tsx";

export { renderChildren } from "./baseComponents.tsx";

const canonicalRendererRegistry: RendererRegistry = {
  "lp.text": renderText,
  "lp.kicker": renderKicker,
  "lp.meta-row": renderMetaRow,
  "lp.image": renderImage,
  "lp.icon": renderIcon,
  "lp.button": renderButton,
  "lp.chip": renderChip,
  "lp.card": renderCard,
  "lp.stack": renderStack,
  "lp.grid": renderGrid,
  "lp.pager": renderPager,
  "lp.list-row": renderListRow,
  "lp.divider": renderDivider,
  "lp.stat": renderStat,
  "lp.progress": renderProgress,
  "lp.avatar": renderAvatar,
  "lp.media-frame": renderMediaFrame,
  "lp.action-row": renderActionRow,
  "lp.ad-container": renderAdContainer,
  "lp.chart-elements": renderChartElements,
  "lp.async-state": renderAsyncState,
  "lp.input-field": renderInputField,
  "lp.select": renderSelect,
  "lp.checkbox": renderCheckbox,
  "lp.choice-group": renderChoiceGroup,
  "lp.slider": renderSlider,
  "lp.form": renderForm,
  "lp.tabs": renderTabs,
  "lp.layout-page": renderLayoutPage,
  "lp.layout-grid": renderLayoutGrid,
  "lp.layout-slot": renderLayoutSlot,
  "lp.rich-text": renderRichText,
  "lp.list": renderList,
  "lp.list-item": renderListItem,
  "lp.table": renderTable,
  "lp.code-block": renderCodeBlock,
  "lp.blockquote": renderBlockquote,
  "lp.math": renderMath,
  "lp.aegis-block": renderAegisBlock,
  "lp.download": renderDownload,
  "lp.popover": renderPopover,
  "lp.flow": renderFlow,
  "lp.map": renderMap,
};

const legacyRendererRegistry = Object.fromEntries(
  Object.entries(legacyFoundationComponentAliases).map(([legacyName, canonicalName]) => [legacyName, canonicalRendererRegistry[canonicalName]]),
) as Record<string, ComponentRenderer>;

export const foundationRendererRegistry: RendererRegistry = Object.freeze({
  ...canonicalRendererRegistry,
  ...legacyRendererRegistry,
});

function hasRenderableChildren(component: A2uiComponent): boolean {
  return Array.isArray(component.children) && component.children.some((id) => typeof id === "string");
}

function collectResolvedProps(component: A2uiComponent, context: RenderContext): [string, string][] {
  const rows: [string, string][] = [];
  for (const [key, value] of Object.entries(component)) {
    if (["id", "component", "children", "accessibility", "fallback"].includes(key)) continue;
    const resolved = resolveValue(value, context.binding, context.valueFunctions);
    if (resolved === undefined || resolved === null) continue;
    const printed = isRecord(resolved) || Array.isArray(resolved) ? JSON.stringify(resolved) : String(resolved);
    rows.push([key, printed.length > 160 ? `${printed.slice(0, 157)}...` : printed]);
  }
  return rows;
}

export function UnsupportedComponent({ component, context }: { component: A2uiComponent; context: RenderContext }) {
  const rows = collectResolvedProps(component, context);
  return (
    <section className="a2ui-unsupported" data-a2ui-component={component.component}>
      <p className="lp-kicker default">Unsupported component</p>
      <p className="lp-title">{component.component}</p>
      {rows.length ? <dl className="a2ui-unsupported-data">{rows.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl> : null}
    </section>
  );
}

function GuardCard({ title, detail }: { title: string; detail: string }) {
  return <section className="a2ui-unsupported" data-a2ui-guard="true"><p className="lp-kicker default">{title}</p><p className="lp-caption">{detail}</p></section>;
}

export function RenderComponent({ componentId, context }: { componentId: string; context: RenderContext }) {
  if (context.depth > maxRenderDepth) return <GuardCard title="Depth limit" detail={`Stopped at ${componentId}.`} />;
  if (context.ancestors.includes(componentId)) return <GuardCard title="Cycle detected" detail={`Component "${componentId}" references an ancestor.`} />;
  const component = context.state.components[componentId];
  if (!component) return <GuardCard title="Missing component" detail={`No component with id "${componentId}".`} />;
  if (component.visible !== undefined && resolveBoolean(component.visible, context.binding, context.valueFunctions) === false) {
    return null;
  }
  const renderer = context.registry[component.component];
  if (renderer === renderButton && readFallback(component)?.strategy === "hide") {
    const action = resolveAction(component.action ?? component.tapAction, component, context);
    if (!action || (action.kind === "event" && !context.actionSession?.hostAccepts(action))) return null;
  }
  if (renderer) {
    const scope = actionScope(component.id, context.binding.itemPointer);
    const scoped = { ...context, actionScopes: { ...context.actionScopes, [component.id]: scope } };
    return <>{renderer(component, scoped)}<ActionFeedback context={scoped} scope={scope} /></>;
  }
  // An unregistered Host node draws its declared fallback; other unknown names are unchanged.
  if (isHostComponentName(component.component)) {
    const fallback = renderComponentFallback(component);
    if (fallback !== undefined) return fallback;
  }
  if (hasRenderableChildren(component)) {
    return <div className="a2ui-degraded-container" data-a2ui-component={component.component}>{renderChildren(component, context)}</div>;
  }
  return <UnsupportedComponent component={component} context={context} />;
}
