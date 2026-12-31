from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
import json
import re
from collections.abc import Callable, Collection, Iterator
from functools import wraps
from math import isclose, isfinite
from typing import Any, ParamSpec

from littlepress_contracts.catalog import LOCAL_CALCULATION_CAPABILITY
from littlepress_generation.lpml import (
    AuthoringCompileError,
    AuthoringLimits,
    WIDGET_LPML_FORMAT,
    MISSING,
    chart_problem_message,
    chart_problems,
    chart_window,
    WINDOWED_CHART_KINDS,
    windowed_chart_rows,
    read_source,
    resolve_json_pointer,
    project_widget_data,
    WidgetLpmlFrontend,
    compile_surface_ir,
    compile_widget_components,
    read_bare_pointers,
    read_misspelt_paths,
)
from littlepress_contracts.contracts import (
    CONTRACT_VERSION,
    ArtifactSource,
    AuthoringDocument,
    AuthoringNode,
    CatalogReference,
    HostAction,
    HostActions,
    SurfaceIR,
)

from littlepress_contracts.catalog import (
    LITTLEPRESS_CATALOG_ID,
    catalog_data_shapes,
    catalog_icon_names,
    style_pack_choices,
)
from littlepress_generation.a2ui.contract import build_release_manifest, protocol_descriptor
from littlepress_generation.a2ui.messages import build_create_surface
from littlepress_generation.surface.validation import SURFACE_BUDGETS
from littlepress_generation.surface.versions import CATALOG_VERSION, STYLE_PACK_VERSION
from littlepress_generation.surface.text_utils import iso_now, slugify

from .answer_tables import inline_answer_tables, prepare_answer_tables
from littlepress_generation.lpml.host_components import is_host_component

from .filled_text import fill_text, read_filled_text
from .models import WidgetActionCapability, WidgetSurfaceRequest


ICON_NAMES = frozenset(catalog_icon_names())


def widget_host_actions(request: WidgetSurfaceRequest) -> HostActions:
    return HostActions(allowed=[HostAction.model_validate({
        **action.model_dump(exclude={"handler", "payload_schema"}),
        "payload_schema": action.payload_schema or {
            "type": "object", "properties": {}, "additionalProperties": False},
    }) for action in request.allowed_actions], required=request.required_actions)


def parse_widget_lpml(lpml: str, limits: AuthoringLimits | None = None) -> AuthoringNode:
    return WidgetLpmlFrontend(limits).parse(lpml).root


def _walk(node: AuthoringNode, tag: str | None = None) -> Iterator[AuthoringNode]:
    if tag is None or node.tag == tag:
        yield node
    for child in node.children:
        yield from _walk(child, tag)


def widget_surface_id(request: WidgetSurfaceRequest) -> str:
    canonical = json.dumps(
        {
            "project_id": request.project_id,
            "intent": request.question,
            "data": request.data,
            "answer": request.answer,
            "instructions": request.instructions,
            "locale": request.locale,
            "actions": [action.model_dump(mode="json") for action in request.allowed_actions],
            "required_actions": request.required_actions,
            "style_ref": request.style_ref,
            "footprint": request.footprint,
            "state": request.state,
            "benchmark_id": request.benchmark_id,
            "chrome": request.chrome.model_dump(mode="json"),
        },
        ensure_ascii=False,
        sort_keys=True,
        separators=(",", ":"),
    )
    digest = sha256(canonical.encode("utf-8")).hexdigest()[:10]
    label = slugify(request.benchmark_id or "surface")[:42] or "surface"
    return f"widget.{label}.{digest}"


def _validated_icon(
    icon: str,
    *,
    context: str,
    allowed_icon_names: frozenset[str] | None,
    source_path: str = "",
) -> str:
    if icon not in ICON_NAMES:
        raise AuthoringCompileError("component_value_invalid", source_path, f"{context} is not an Atlas icon name.")
    if allowed_icon_names is not None and icon not in allowed_icon_names:
        raise AuthoringCompileError("component_value_invalid", source_path, f"{context} is outside this request's icon candidate set.")
    return icon


def _icon(
    element: AuthoringNode,
    name: str,
    allowed_icon_names: frozenset[str] | None,
) -> str | None:
    value = element.attributes.get(name)
    if value is None or not value.strip():
        return None
    icon = value.strip()
    return _validated_icon(
        icon,
        context=f"<{element.tag}> {name}",
        allowed_icon_names=allowed_icon_names,
    )


def _title_from_data(request: WidgetSurfaceRequest) -> str:
    data = request.data if isinstance(request.data, dict) else {}
    candidates: list[Any] = [data.get("title")]
    header = data.get("header")
    if isinstance(header, dict):
        candidates.extend([header.get("title"), header.get("label")])
    for value in candidates:
        if isinstance(value, str) and value.strip():
            return value.strip()[:160]
    return request.question.strip()[:160]


def _validate_action_contract(root: AuthoringNode, request: WidgetSurfaceRequest) -> None:
    """The actions the markup renders: only the Host's, and every required one.

    Where a button sits, which colour it takes and what comes before a high-risk action are
    the prompt's to recommend, never checked here (decided 2026-10-08): layout is
    tailored with each business partner, and moving or refusing the model's layout risks
    more than it gains. The component compiler still requires item-bound actions to appear on their own list rows,
    and checks the Host's declared payload bindings.
    """
    allowed = {action.name for action in request.allowed_actions}
    rendered = {
        action_name
        for element in _walk(root)
        if element.tag in {"ui-button", "ui-result-list", "ui-list", "ui-form"}
        if (action_name := (element.attributes.get("action") or "").strip())
    }
    rendered_undeclared = sorted(rendered - allowed)
    if rendered_undeclared:
        raise ValueError(f"Action {rendered_undeclared[0]!r} is not declared in allowed_actions.")
    missing_required = sorted(set(request.required_actions) - rendered)
    if missing_required:
        raise ValueError(f"Widget markup omits required actions: {', '.join(missing_required)}")


_BASE_COMPONENT_NAMES = {
    "lp.stack": "LPStack_Default",
    "lp.card": "LPCard_Default",
    "lp.grid": "LPGrid_Default",
    "lp.text": "LPText_Default",
    "lp.kicker": "LPKicker_Default",
    "lp.icon": "LPIcon_Default",
    "lp.meta-row": "LPMetaRow_Default",
    "lp.chip": "LPChip_Default",
    "lp.image": "LPImage_Default",
    "lp.stat": "LPStat_Default",
    "lp.progress": "LPProgress_Default",
    "lp.list-row": "LPListRow_Default",
    "lp.divider": "LPDivider_Default",
    "lp.input-field": "LPInputField_Default",
    "lp.button": "LPButton_Default",
    "lp.select": "LPSelect_Default",
    "lp.checkbox": "LPCheckbox_Default",
    "lp.choice-group": "LPChoiceGroup_Default",
    "lp.slider": "LPSlider_Default",
    "lp.form": "LPForm_Default",
    "lp.tabs": "LPTabs_Default",
}


# A Chat Widget table shows at most 12 rows. The Atlas table takes more (a Flow Report
# fills it up to its catalog limit), so this is the Widget's own rule, checked at compile
# time and on every data refresh rather than left to the catalog data shape.
WIDGET_MAX_COMPARISON_ROWS = 12
# A Chat Widget bar chart shows at most 16 categories (rows). The Atlas bar chart takes
# more for a Flow Report, so this is the Widget's own rule too, checked the same two ways.
WIDGET_MAX_BAR_ROWS = 16


@dataclass(frozen=True, slots=True)
class WidgetCompileLimits:
    """How large one compiled surface may be. The defaults are the Chat Widget's.

    A Flow Report body is compiled by this same compiler and passes its own limits
    (``report/workflow.py``); nothing else differs between the two.

    - ``max_nodes``: markup nodes Foundation parses (root and containers included), and
      the components they compile to, so also the component budget ``validate_a2ui``
      checks.
    - ``max_bytes``: the size of the markup Foundation parses.
    - ``max_comparison_rows``: the rows one ``ui-comparison`` may bind.
    - ``max_bar_rows``: the rows one ``ui-chart kind="bar"`` may bind.
    - ``max_text_chars``: the data text the card draws that ``validate_a2ui`` allows (the
      Chat Widget's 8,000, as ``SURFACE_BUDGETS["chat_widget"]``); data it does not draw
      does not count.

    None in ``max_nodes``, ``max_bytes`` or ``max_text_chars`` means no limit: a Flow Report
    body is bounded only by the model's output ceiling.
    """

    max_nodes: int | None = AuthoringLimits().max_nodes
    max_bytes: int | None = AuthoringLimits().max_bytes
    max_comparison_rows: int = WIDGET_MAX_COMPARISON_ROWS
    max_bar_rows: int = WIDGET_MAX_BAR_ROWS
    max_text_chars: int | None = SURFACE_BUDGETS["chat_widget"]["maxTextChars"]

    def authoring(self) -> AuthoringLimits:
        return AuthoringLimits(max_nodes=self.max_nodes, max_bytes=self.max_bytes)

    def budget(self) -> dict[str, int | None]:
        """The budget for ``validate_a2ui``: ``max_nodes`` components and ``max_text_chars``."""
        return {"maxComponents": self.max_nodes, "maxTextChars": self.max_text_chars}


WIDGET_COMPILE_LIMITS = WidgetCompileLimits()

# The Atlas components a Widget tag compiles to. Each must declare a catalog data
# shape for the blocks it binds, so malformed data fails validation instead of rendering.
SEMANTIC_COMPONENTS = {
    "ui-metric-group": "MetricStrip_MetricRow",
    "ui-timeline": "BenefitList_StepFlow",
    "ui-comparison": "ComparisonTable_Default",
}
# A chart routes on its kind alone. Every kind reads the fields the author named,
# defaulting to label and value, so one row carrying one number and one row carrying four
# are the same component with a different series count: there is one bar chart and one
# line chart, whatever the series count.
# Foundation also parses kind="diverging" (Lite draws a generic chart for it), but its
# Atlas component has no data shape, so Widgets reject it with a repairable message.
CHART_COMPONENTS = {
    "bar": "InsightChart_BarChart",
    "line": "InsightChart_LineChart",
    "area": "InsightChart_AreaChart",
    "pie": "InsightChart_PieChart",
    "donut": "InsightChart_PieChart",
    "radar": "InsightChart_RadarInsightChart",
    "radial": "InsightChart_RadialBarChart",
    "scatter": "InsightChart_QuadrantMap",
}
CHART_KINDS = tuple(CHART_COMPONENTS)
# The loading and error placeholder a streamed surface shows before its content arrives.
ASYNC_STATE_COMPONENT = "LPAsyncState_Default"
# Every catalog component a Widget or Report body can compile to. A Flow Report body goes
# through this same compiler, so this is the whole of what generation emits; the catalog
# exports more (Atlas keeps components no markup reaches), and partners are promised only
# these. `GET /v1/catalogs` lists exactly this set.
GENERATED_COMPONENTS: frozenset[str] = frozenset(
    {
        *_BASE_COMPONENT_NAMES.values(),
        *SEMANTIC_COMPONENTS.values(),
        *CHART_COMPONENTS.values(),
        ASYNC_STATE_COMPONENT,
    }
)
# Which kinds take a variant, and which values. A kind missing here takes none.
# A scatter needs no value for its default look, so only the quadrant tint is named.
CHART_VARIANTS = {
    "bar": ("grouped", "stacked"),
    "area": ("overlay", "stacked"),
    "scatter": ("quadrant",),
}
# What one row is called in an error the model repairs from, and what to do about it.
CHART_ROW_NOUNS = {
    "pie": "slices",
    "donut": "slices",
    "radar": "axes",
    "radial": "tracks",
    "scatter": "points",
}
# A pie is the one row limit the report standard does not raise, so its message has to
# carry the remedy in words rather than point at another chart and leave it there.
_SLICE_ADVICE = (
    'Keep the top 5 and group the rest into one "Other" slice, then put the full list in a '
    'ui-result-list; more than 6 slices cannot be read at any width.'
)
CHART_ROW_ADVICE = {
    "pie": _SLICE_ADVICE,
    "donut": _SLICE_ADVICE,
    "radar": 'Radar draws 5 or 6 axes; keep the strongest or use kind="bar".',
    "radial": 'Radial draws at most 4 tracks; keep the largest or use kind="bar".',
    "scatter": 'Group the tail into one point or filter the list before binding it.',
}
_DEFAULT_ROW_ADVICE = "Group the tail into one row or split into two charts."


def _window_advice(most: int) -> str:
    """The fix for a time series longer than a line or area chart draws in a Widget."""
    return (
        f'Add window="last:{most}" to draw the latest {most} rows, and say the period in the '
        "caption; keep the full rows in a table only if the user needs them."
    )
CHART_TOO_FEW_ADVICE = {
    "radar": 'Radar draws 5 or 6 axes; use kind="bar" for fewer.',
}
_DEFAULT_TOO_FEW_ADVICE = "Use a metric group for a single value."

# The attributes that carry one whole block of data. Everything these components draw
# comes from the block, so a block that arrived empty leaves them with nothing to say.
WHOLE_DATA_BINDINGS = {
    "ui-chart": ("source",),
    "ui-metric-group": ("source",),
    "ui-timeline": ("source",),
    "ui-result-list": ("source",),
    "ui-list": ("source",),
    "ui-comparison": ("rows", "columns"),
}
# Containers that draw nothing of their own, so one left holding nothing after a skip
# is a blank box. The first three are the set Foundation's own normalizer removes; a
# grid behaves the same way. ui-tab is deliberately absent: dropping a panel would
# renumber the tabs the author wrote, including initial-index.
REMOVABLE_WHEN_EMPTY = frozenset({"ui-row", "ui-column", "ui-card", "ui-grid"})


def _chart_kind(node: AuthoringNode) -> str:
    return (node.attributes.get("kind") or "bar").strip().lower()


def _takes_unit(kind: str) -> bool:
    """Whether one unit can name everything this kind draws.

    A scatter measures a different thing on each axis, so a single ``unit`` cannot
    label both: appending it produced "Effort (story points, weighted score,
    accounts)" on both axes of the 2026-09-20 acceptance run. The series labels name
    the axes instead, and the unit is dropped the way variant and orientation are.
    """
    return kind != "scatter"


def _accepts_presentation(kind: str, attribute: str, value: str) -> bool:
    """Whether this kind draws the layout the author asked for.

    ``variant`` and ``orientation`` only choose a look, so a value the routed component
    cannot use is dropped with a warning rather than failing the whole Widget.
    """
    if attribute == "orientation":
        return kind == "bar"
    return value in CHART_VARIANTS.get(kind, ())


def _chart_fields(node: AuthoringNode, attribute: str, default: str) -> list[str]:
    """Re-read a comma-separated field list Foundation has already validated."""
    raw = (node.attributes.get(attribute) or "").strip()
    if not raw:
        return [default]
    return [field.strip() for field in raw.split(",") if field.strip()]


def _is_series_number(value: Any) -> bool:
    """A JSON number a chart can draw; `True` is an `int` in Python but is not a value."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    # An integer too large for a float (``10**401`` parses from JSON) is not a number here,
    # and isfinite would raise on it.
    try:
        return isfinite(value)
    except OverflowError:
        return False


def numeric_fields_in_every_row(rows: list[Any]) -> list[str]:
    """Fields holding a number in every row, in the key order of the first row.

    Python keeps the key order a JSON object was parsed with; no renderer can rely on it
    (RFC 8259 leaves objects unordered, JavaScript moves integer-like keys first, Swift
    drops the order, jsonb storage reorders it). So a chart's series order is settled here,
    once, and written into ``seriesFields``. Any row that is not an object yields nothing.
    """
    records = [row for row in rows if isinstance(row, dict)]
    if not records or len(records) != len(rows):
        return []
    named = [name for name, value in records[0].items() if _is_series_number(value)]
    return [name for name in named if all(_is_series_number(row.get(name)) for row in records)]


# The field names series-paths can spell. Foundation's authoring grammar owns this rule and
# keeps its pattern private; it is repeated here only so a filled series-paths never names a
# field the author could not have written. Keep the two in step.
_SERIES_FIELD_NAME = re.compile(r"[A-Za-z_][A-Za-z0-9_.-]*")


def _looks_like_identifier(field: str) -> bool:
    """``id``, ``account_id`` and ``accountId`` name a record, not an amount."""
    return field == "id" or field.endswith("_id") or field.endswith("Id")


def _total_columns(rows: list[dict[str, Any]], fields: list[str]) -> list[str]:
    """The fields that equal the sum of the other fields in every row.

    A total needs at least two parts, so this only looks at three or more fields; with
    two, "the sum of the others" is just the other column.
    """
    if len(fields) < 3:
        return []
    return [
        field
        for field in fields
        if all(
            isclose(
                row[field],
                sum(row[other] for other in fields if other != field),
                rel_tol=1e-6,
                abs_tol=1e-9,
            )
            for row in rows
        )
    ]


def _series_label_count(node: AuthoringNode, data: dict[str, Any]) -> int | None:
    """How many legend names the author wrote, or None when there are none to count.

    A malformed list or binding is left to the shared compiler, which reports it.
    """
    raw = node.attributes.get("series-labels")
    if raw is None:
        return None
    token = raw.strip()
    if token.startswith("{$") and token.endswith("}"):
        pointer = token[2:-1]
        try:
            resolved = read_source(data, "" if pointer == "/" else pointer)
        except ValueError:
            return None
        return len(resolved) if isinstance(resolved, list) and resolved else None
    if "{$" in token:
        return None
    return len(raw.split(","))


def _series_paths_from_rows(
    node: AuthoringNode, rows: list[Any], kind: str, data: dict[str, Any]
) -> tuple[list[str] | None, str | None]:
    """The series of a chart that names none, read from its own rows, or why not.

    The candidates are the fields that hold a number in every row, other than the label,
    in the order of the first row. They are used only when that is unambiguous: at least
    one, no more than this kind draws, none that looks like an identifier, and none that
    is the total of the others. Otherwise the author has to say, and the message lists the
    field names; it never repeats a value from the rows.
    """
    if not rows:
        return None, (
            f'<ui-chart> kind="{kind}" has no rows to read its series from; '
            "add series-paths naming the number fields to draw."
        )
    stray = next(
        (index for index, row in enumerate(rows, start=1) if not isinstance(row, dict)), None
    )
    if stray is not None:
        # The shared compiler says this too, but only once the series are known.
        return None, f"<ui-chart> row {stray} must be an object."
    label = (node.attributes.get("label-path") or "label").strip()
    candidates = [field for field in numeric_fields_in_every_row(rows) if field != label]
    limit = catalog_data_shapes(CHART_COMPONENTS[kind])["seriesFields"]["maxItems"]
    reasons: list[str] = []
    if not candidates:
        reasons.append(f'no field other than label-path "{label}" is a number in every row')
    elif len(candidates) > limit:
        reasons.append(
            f'the rows carry {len(candidates)} number fields and kind="{kind}" draws at most {limit}'
        )
    unnamed = [field for field in candidates if not _SERIES_FIELD_NAME.fullmatch(field)]
    for field in unnamed:
        reasons.append(
            f'"{field}" cannot be written in series-paths (a field name starts with a letter '
            "or _ and uses only letters, digits, _ . -)"
        )
    identifiers = [field for field in candidates if _looks_like_identifier(field)]
    for field in identifiers:
        reasons.append(f'"{field}" looks like an identifier, not an amount')
    totals = _total_columns(rows, candidates)
    for field in totals:
        reasons.append(f'"{field}" is the sum of the other number fields in every row')
    labels = _series_label_count(node, data)
    if not reasons and labels is not None and labels != len(candidates):
        reasons.append(
            f"series-labels has {labels} entries for {len(candidates)} number fields"
        )
    if not reasons:
        return candidates, None
    listed = ", ".join(candidates) or "none"
    suggested = [
        field
        for field in candidates
        if field not in unnamed and field not in identifiers and field not in totals
    ]
    example = f' such as series-paths="{",".join(suggested[:limit])}"' if suggested else ""
    return None, (
        f'<ui-chart> kind="{kind}" has no series-paths, and its rows do not settle which '
        f"fields to draw: {'; '.join(reasons)}. Add series-paths{example} naming the fields "
        f"in the order to draw them. Number fields in every row: {listed}."
    )


def _require_routable_kind(node: AuthoringNode) -> str:
    """The chart kind, or a repairable error naming the kinds a Widget can draw."""
    kind = _chart_kind(node)
    if kind not in CHART_COMPONENTS:
        offered = ", ".join(f'"{name}"' for name in CHART_KINDS[1:])
        raise ValueError(
            f'<ui-chart> kind="{kind}" is not available in Widgets; use one of '
            f'kind="{CHART_KINDS[0]}", {offered}, '
            "and add label-path and series-paths when one row carries several values."
        )
    return kind


def _readable_chart_rows(node: AuthoringNode, data: dict[str, Any]) -> list[Any] | None:
    """The rows behind a chart's source binding, or None when the binding is not readable.

    An unreadable binding is the shared compiler's to report, with its own message.
    """
    source = (node.attributes.get("source") or "").strip()
    if not (source.startswith("{$") and source.endswith("}")):
        return None
    try:
        rows = read_source(data, source[2:-1])
    except ValueError:
        return None
    # A missing path resolves to MISSING and anything else that is not a list is not rows.
    return rows if isinstance(rows, list) else None


def _drawn_chart_rows(node: AuthoringNode, data: dict[str, Any]) -> list[Any] | None:
    """The rows a chart draws: its ``window`` of the source rows, or all of them."""
    rows = _readable_chart_rows(node, data)
    return None if rows is None else windowed_chart_rows(node, rows)[0]


def _fill_series_paths(node: AuthoringNode, data: dict[str, Any]) -> AuthoringNode:
    """This subtree with ``series-paths`` written on every chart whose rows settle it.

    The model may leave the series out: the default is the data's own order, read here in
    Python where that order still exists. A chart whose rows do not settle it is left as it
    was, and ``_validate_charts`` asks the author for ``series-paths``.
    """
    update: dict[str, Any] = {
        "children": [_fill_series_paths(child, data) for child in node.children]
    }
    if node.tag == "ui-chart" and "series-paths" not in node.attributes:
        kind = _chart_kind(node)
        rows = _drawn_chart_rows(node, data)
        if kind in CHART_COMPONENTS and rows is not None:
            fields, _ = _series_paths_from_rows(node, rows, kind, data)
            if fields is not None:
                update["attributes"] = {**node.attributes, "series-paths": ",".join(fields)}
    return node.model_copy(update=update)


def _empty_block(node: AuthoringNode, data: dict[str, Any]) -> tuple[str, str] | None:
    """The first whole-data binding on this node that resolved to an empty list.

    Only an empty list counts. A binding that is missing, malformed, or points at
    something that is not a list stays the error it already is: those are authoring
    mistakes, while a feed that carried no rows today is ordinary in a daily report.
    """
    for attribute in WHOLE_DATA_BINDINGS.get(node.tag, ()):
        raw = (node.attributes.get(attribute) or "").strip()
        if not (raw.startswith("{$") and raw.endswith("}")):
            continue
        try:
            resolved = read_source(data, raw[2:-1])
        except ValueError:
            continue
        if isinstance(resolved, list) and not resolved:
            return attribute, raw
    return None


def _skip_empty_blocks(
    node: AuthoringNode,
    data: dict[str, Any],
    required_actions: frozenset[str],
    notes: list[tuple[str, str]] | None,
    omitted_blocks: list[dict[str, Any]] | None = None,
) -> AuthoringNode:
    """This subtree without the whole-data components whose block arrived empty.

    A feed that did not arrive is normal for a daily report, so the component is not
    drawn and the rest of the Widget is built as authored. Decided 2026-09-21.
    A component carrying an action the Host declared required is kept even when empty:
    dropping it would take a required action off the card without anyone saying so.
    """
    kept: list[AuthoringNode] = []
    for child in node.children:
        empty = _empty_block(child, data)
        action = (child.attributes.get("action") or "").strip()
        if empty is not None and action not in required_actions:
            # A kind no Widget can draw stays an error even with nothing to draw, so a
            # typo does not compile today and fail the day the feed arrives.
            if child.tag == "ui-chart":
                _require_routable_kind(child)
            attribute, binding = empty
            if omitted_blocks is not None:
                declaration = child.model_copy(update={
                    "attributes": {name: child.attributes[name].strip() for name in WHOLE_DATA_BINDINGS[child.tag]
                                   if name in child.attributes and child.attributes[name].strip().startswith("{$")
                                   and child.attributes[name].strip().endswith("}")}, "children": []})
                omitted_blocks.append({"node": declaration.model_dump(mode="json"), "empty_attribute": attribute})
            if notes is not None:
                notes.append(
                    (
                        "empty_data_component_skipped",
                        f'<{child.tag}> {attribute}="{binding}" is an empty list, so the '
                        "component was not drawn; the rest of the Widget is unchanged.",
                    )
                )
            continue
        pruned = _skip_empty_blocks(child, data, required_actions, notes, omitted_blocks)
        # Only a container emptied by a skip goes; one the author wrote empty is left
        # exactly as it was, so this never changes a document that skipped nothing.
        if pruned.tag in REMOVABLE_WHEN_EMPTY and child.children and not pruned.children:
            continue
        kept.append(pruned)
    return node.model_copy(update={"children": kept})


# A button inside one of these is on screen only with it, or belongs to it: a tab panel,
# a form, or a list row. It never stands in for, or is replaced by, one outside.
_ENCLOSING_TAGS = frozenset({"ui-tabs", "ui-form", "ui-list"})


def _without_buttons(root: AuthoringNode, removed: set[int]) -> AuthoringNode:
    """``root`` without the nodes whose ``id`` is in ``removed``, and what they leave behind.

    A row, column, card or grid that held only removed buttons goes with them, as a blank box
    would. When the last child of a container goes, a ``ui-divider`` it leaves at the end goes
    too: it separated the footer from what came before, and nothing follows it now. A divider
    the model wrote at the end of a container stays.
    """

    def without(node: AuthoringNode) -> AuthoringNode:
        kept: list[AuthoringNode] = []
        tail_removed = False
        for child in node.children:
            tail_removed = False
            if id(child) in removed:
                tail_removed = True
                continue
            pruned = without(child)
            if pruned.tag in REMOVABLE_WHEN_EMPTY and child.children and not pruned.children:
                tail_removed = True
                continue
            kept.append(pruned)
        if tail_removed:
            while kept and kept[-1].tag == "ui-divider":
                kept.pop()
        return node.model_copy(update={"children": kept})

    return without(root)


def _drop_host_action_buttons(
    root: AuthoringNode,
    required_actions: Collection[str],
    notes: list[tuple[str, str]] | None,
    *,
    held: Collection[str] = (),
) -> AuthoringNode:
    """This tree without the standalone ``ui-button`` for an action a ``ui-host`` already fires.

    The declaration contract says so: listing an action in a component's ``actions`` means
    the component draws its own control for it, so a separate button for the same action is
    a second copy of one the reader already sees. Unlike a repeated button, it goes wherever
    it sits, before or after the ``ui-host``.

    ``held`` names actions whose buttons go even with no ``ui-host`` yet: a streamed partial
    holds them back until a ``ui-host`` arrives or the stream ends, so a button never shows
    and then disappears.

    A required action keeps its button: a ``ui-host`` does not count toward
    ``required_actions`` (a client drawing the Host's fallback shows no button). A
    ``ui-host`` or a button inside a tab panel, a form or a list row takes no part, for the
    reason ``_drop_repeated_buttons`` gives.
    """
    hosted: dict[str, str] = {}
    buttons: list[tuple[AuthoringNode, str]] = []

    def collect(node: AuthoringNode, enclosed: bool) -> None:
        for child in node.children:
            if not enclosed:
                if child.tag == "ui-host":
                    for action in (child.attributes.get("action") or "").split():
                        hosted.setdefault(action, (child.attributes.get("name") or "").strip())
                action = (child.attributes.get("action") or "").strip()
                if child.tag == "ui-button" and action:
                    buttons.append((child, action))
            collect(child, enclosed or child.tag in _ENCLOSING_TAGS)

    collect(root, False)
    required = set(required_actions)
    held_back = set(held) - required
    duplicates = [
        (button, action)
        for button, action in buttons
        if action not in required and (action in hosted or action in held_back)
    ]
    if not duplicates:
        return root
    cleaned = _without_buttons(root, {id(button) for button, _ in duplicates})
    if notes is not None:
        for _, action in duplicates:
            notes.append(
                (
                    "host_action_button_removed",
                    f'Removed <ui-button> for action "{action}": the <ui-host name="{hosted.get(action, "")}"> '
                    "on this surface already draws it.",
                )
            )
    return cleaned


def _drop_repeated_buttons(
    root: AuthoringNode, notes: list[tuple[str, str]] | None
) -> AuthoringNode:
    """This tree without the standalone ``ui-button`` copies a later copy already shows.

    A model sometimes shows one action twice, usually as a header button and again at the
    bottom. The last one stays, because a chat widget works better with its button at the
    bottom (decided 2026-10-08, from OpenAI chat widget patterns); nothing else
    in the layout moves. A list row's action belongs to its item and a form's submit is not
    a standalone button, so neither counts.

    A button in a ``ui-list`` row acts on its own item, so it takes no part either.

    A button inside a ``ui-tabs`` or a ``ui-form`` takes no part (decided 2026-10-09):
    it is never removed and never counts as the later copy, so among the copies outside both,
    the earlier ones go and the last stays. A copy in a tab panel is on screen only while
    that panel is, and a button in a form belongs to the form, so neither stands in for a
    copy outside, and no removal can empty a panel or a form.
    """
    buttons: list[tuple[AuthoringNode, str, bool]] = []

    def collect(node: AuthoringNode, enclosed: bool) -> None:
        for child in node.children:
            action = (child.attributes.get("action") or "").strip()
            if child.tag == "ui-button" and action:
                buttons.append((child, action, enclosed))
            collect(child, enclosed or child.tag in _ENCLOSING_TAGS)

    collect(root, False)
    repeated = {
        id(button)
        for position, (button, action, enclosed) in enumerate(buttons)
        if not enclosed
        and any(
            later_action == action and not later_enclosed
            for _, later_action, later_enclosed in buttons[position + 1 :]
        )
    }
    if not repeated:
        return root

    cleaned = _without_buttons(root, repeated)
    if notes is not None:
        totals: dict[str, int] = {}
        for _, action, _ in buttons:
            totals[action] = totals.get(action, 0) + 1
        seen: dict[str, int] = {}
        for button, action, _ in buttons:
            seen[action] = seen.get(action, 0) + 1
            if id(button) in repeated:
                notes.append(
                    (
                        "repeated_action_button_removed",
                        f'Removed <ui-button> {seen[action]} of {totals[action]} for action '
                        f'"{action}": a later button for the same action is on screen '
                        "whenever this one is.",
                    )
                )
    return cleaned


def _validate_charts(
    root: AuthoringNode,
    data: dict[str, Any],
    notes: list[tuple[str, str]] | None,
    max_bar_rows: int,
    windows: bool = True,
) -> None:
    """Check every chart, reporting all of one chart's problems in a single message.

    The model gets one repair round. Raising on the first problem spends that round on it
    and lets the second surface only after the budget is gone, which is how half of the
    2026-09-20 acceptance runs failed.

    ``windows`` says whether this output projects a chart's ``window`` into its runtime data.
    A Chat Widget does; a Flow Report projects its own rows, so there a window is refused
    rather than checked here and then drawn over every row.
    """
    for node in _walk(root, "ui-chart"):
        kind = _require_routable_kind(node)
        if not windows and "window" in node.attributes:
            raise AuthoringCompileError(
                "invalid_prop",
                "/root/ui-chart",
                '<ui-chart> window is available only in a Chat Widget; a report chart draws '
                "every row it binds, so remove window.",
            )
        source_rows = _readable_chart_rows(node, data)
        if source_rows is None:
            # The shared compiler owns the source binding; it reports a missing, malformed
            # or unresolvable one with its own message.
            continue
        # chart_problems reads the window itself; the checks below see only the drawn rows.
        rows, offset = windowed_chart_rows(node, source_rows)
        if "series-paths" in node.attributes:
            # Bar and line route to their multi-series components whatever the author
            # wrote, so the private compiler always reads named fields even when Lite would not.
            _, problems = chart_problems(node, source_rows, data, named_fields=True)
            messages = [message for _, message in problems]
            fields = _chart_fields(node, "series-paths", "value")
        else:
            # ``_fill_series_paths`` could not settle the series from the rows. The shared
            # field checks would test a default ``value`` column nobody asked for, so only
            # the enum checks run, beside the one message that asks for series-paths.
            _, problems = chart_problems(node, source_rows, data, named_fields=False)
            messages = [message for _, message in problems]
            _, missing = _series_paths_from_rows(node, rows, kind, data)
            if missing is not None:
                messages.append(missing)
            fields = []
        messages.extend(
            _chart_business_problems(
                node, rows, kind, fields, max_bar_rows, offset=offset, windows=windows
            )
        )
        _collect_dropped_properties(node, kind, notes)
        if messages:
            raise AuthoringCompileError("component_value_invalid", node.attributes["source"][2:-1], chart_problem_message(node, messages))


def comparison_row_problem(rows: int, max_rows: int) -> str | None:
    """The repair message for a table longer than this output shows, or None when it fits.

    The markup cannot drop rows from a bound list, so the message names the two fixes the
    author has: bind a shorter list, or show the records in a list, which has no row limit.
    It carries counts only, never the data (2026-09-21 review, D-13a).
    """
    if rows <= max_rows:
        return None
    return (
        f"<ui-comparison> has {rows} rows; the limit is {max_rows}. Bind a list of at most "
        f"{max_rows} rows, or show the records in a ui-result-list, which takes any count."
    )


def _validate_comparisons(root: AuthoringNode, data: dict[str, Any], max_rows: int) -> None:
    """Refuse a table with more rows than this output shows, in words the repair can use.

    A binding that is missing or not a list is left to the shared compiler, which reports
    it with its own message.
    """
    for node in _walk(root, "ui-comparison"):
        raw = (node.attributes.get("rows") or "").strip()
        if not (raw.startswith("{$/") and raw.endswith("}")):
            continue
        try:
            rows = read_source(data, raw[2:-1])
        except ValueError:
            continue
        if isinstance(rows, list):
            problem = comparison_row_problem(len(rows), max_rows)
            if problem is not None:
                raise AuthoringCompileError("component_value_invalid", raw[2:-1], problem)


def _collect_dropped_properties(
    node: AuthoringNode, kind: str, notes: list[tuple[str, str]] | None
) -> None:
    """Record every presentation-only attribute this kind cannot take.

    None of these is a defect: the chart still shows every bound value, so they are
    reported as notes and leave validation status and the publish policy alone.
    """
    if notes is None:
        return
    for attribute in ("variant", "orientation"):
        value = (node.attributes.get(attribute) or "").strip().lower()
        if not value or _accepts_presentation(kind, attribute, value):
            continue
        notes.append(
            (
                "authoring_property_dropped",
                f'<ui-chart> kind="{kind}" cannot draw {attribute}="{value}", so it was '
                "dropped; the chart still shows every bound value.",
            )
        )
    unit = (node.attributes.get("unit") or "").strip()
    if unit and not _takes_unit(kind):
        notes.append(
            (
                "authoring_property_dropped",
                f'<ui-chart> kind="{kind}" has one axis per field, and they do not share a '
                f'unit, so unit="{unit}" was dropped; series-labels name the axes.',
            )
        )


def _chart_business_problems(
    node: AuthoringNode,
    rows: list[Any],
    kind: str,
    fields: list[str],
    max_bar_rows: int,
    *,
    offset: int = 0,
    windows: bool = True,
) -> list[str]:
    """Business rules the shared compiler cannot know: they depend on the routed component.

    Row counts come from the Atlas data shape of that component, so the catalog stays the
    one place a chart's capacity is written down. The one exception is a bar chart, whose
    limit each output passes in (``max_bar_rows``): a Chat Widget shows 16, a Flow Report
    the catalog's 20.

    ``rows`` are the rows the chart draws (its window, when it has one) and ``offset`` the
    source index of the first, so a row named in a message is the row in the source.
    """
    problems: list[str] = []
    shape = catalog_data_shapes(CHART_COMPONENTS[kind])["items"]
    noun = CHART_ROW_NOUNS.get(kind, "rows")
    most = max_bar_rows if kind == "bar" else shape["maxItems"]
    try:
        window = chart_window(node)
    except AuthoringCompileError:
        window = None  # chart_problems has reported it.
    if window is not None and window > most:
        problems.append(
            f'<ui-chart> window="last:{window}" asks for more rows than kind="{kind}" draws; '
            f'the limit is {most}. Write window="last:{most}" or fewer, and say the period in '
            "the caption."
        )
    elif len(rows) > most:
        advice = (
            _window_advice(most)
            if windows and kind in WINDOWED_CHART_KINDS
            else CHART_ROW_ADVICE.get(kind, _DEFAULT_ROW_ADVICE)
        )
        problems.append(f'<ui-chart> kind="{kind}" has {len(rows)} {noun}; the limit is {most}. ' + advice)
    # A chart whose rows arrived empty never reaches this check: it was skipped before
    # the tree was compiled. Only a chart that has rows but too few is a real mistake.
    # (Until 2026-09-21 the comment here claimed an empty chart compiled and degraded to
    # the renderer's fallback. It did not: the catalog data shape turned it into a
    # blocking catalog_shape_error, which failed the whole card.)
    if rows and len(rows) < shape["minItems"]:
        problems.append(
            f'<ui-chart> kind="{kind}" has {len(rows)} {noun}; it needs at least '
            f'{shape["minItems"]}. '
            + CHART_TOO_FEW_ADVICE.get(kind, _DEFAULT_TOO_FEW_ADVICE)
        )
    variant = (node.attributes.get("variant") or "").strip().lower()
    if variant == "stacked" and kind == "bar":
        problems.extend(
            _negative_problems(
                rows,
                fields,
                'variant="stacked"',
                'Stacked bars need values >= 0; use variant="grouped" for gains and losses.',
            )
        )
    elif kind == "area":
        # Overlay or stacked, an area is read from the baseline up, so a value below it
        # would draw a shape that says the opposite of the number.
        problems.extend(
            _negative_problems(
                rows,
                fields,
                f'kind="{kind}"',
                'Areas need values >= 0; use kind="line" for gains and losses.',
                offset=offset,
            )
        )
    elif kind in {"pie", "donut"}:
        problems.extend(
            _negative_problems(
                rows,
                fields,
                f'kind="{kind}"',
                'Pie slices need values >= 0; use kind="bar" for gains and losses.',
            )
        )
        if rows and not any(
            isinstance(row, dict)
            and isinstance(row.get(field), (int, float))
            and not isinstance(row.get(field), bool)
            and row[field] > 0
            for field in fields
            for row in rows
        ):
            problems.append(
                f'<ui-chart> kind="{kind}": every slice is 0, so there is nothing to divide. '
                "Bind a field that carries the counts, or use a metric group."
            )
    elif kind == "radial":
        problems.extend(
            _negative_problems(
                rows,
                fields,
                f'kind="{kind}"',
                'Radial tracks need values >= 0; use kind="bar" for gains and losses.',
            )
        )
    elif kind == "radar":
        # A radar axis is a normalised judgement, not a measurement: the ring is
        # always 0 to 1, so a raw count would silently be drawn as a full ring.
        # The row and the field name locate the problem; the value itself is the
        # partner's data and never appears in an error (2026-09-21 review, D-13a).
        outside = next(
            (
                (index, field)
                for field in fields
                for index, row in enumerate(rows, start=1)
                if isinstance(row, dict)
                and isinstance(row.get(field), (int, float))
                and not isinstance(row[field], bool)
                and not 0 <= row[field] <= 1
            ),
            None,
        )
        if outside is not None:
            index, field = outside
            problems.append(
                f'<ui-chart> kind="radar": row {index} has a "{field}" outside 0-1. '
                'Radar values are normalised scores; bind a 0-1 field or use kind="bar".'
            )
    return problems


def _negative_problems(
    rows: list[Any], fields: list[str], subject: str, remedy: str, *, offset: int = 0
) -> list[str]:
    """A shape measured from a baseline cannot carry a value below it.

    The row number and the field name say where to look; the number itself is the
    partner's data and stays out of the message (2026-09-21 review, D-13a).
    """
    for field in fields:
        for index, row in enumerate(rows, start=offset + 1):
            number = row.get(field) if isinstance(row, dict) else None
            if isinstance(number, (int, float)) and not isinstance(number, bool) and number < 0:
                return [
                    f'<ui-chart> {subject}: row {index} has a negative "{field}". {remedy}'
                ]
    return []


def _semantic_value(node: AuthoringNode, name: str, data: dict[str, Any]) -> Any:
    """Read Atlas-only properties not retained by the base chart fallback."""
    raw = node.attributes.get(name)
    if raw is None:
        return None
    token = raw.strip()
    if token in {"{$}", "{$/}"}:
        return {"path": "/data"}
    if token.startswith("{$/") and token.endswith("}"):
        pointer = token[2:-1]
        if read_source(data, pointer) is MISSING:
            raise AuthoringCompileError("missing_binding", pointer,
                "The selected binding path does not exist in request.data.")
        return {"path": "/data" + pointer}
    if "{$" in token:
        raise ValueError("Bindings must occupy the entire attribute value.")
    return token


def _semantic_component(
    component: dict[str, Any],
    node: AuthoringNode,
    data: dict[str, Any],
) -> dict[str, Any]:
    result: dict[str, Any] = {"id": component["id"], "items": component["values"]}
    if node.tag == "ui-metric-group":
        result.update(
            component=SEMANTIC_COMPONENTS[node.tag],
            heading=_semantic_value(node, "heading", data),
            caption=_semantic_value(node, "caption", data),
        )
    elif node.tag == "ui-timeline":
        result["component"] = SEMANTIC_COMPONENTS[node.tag]
        # The shared compiler has already checked these item fields against the bound steps.
        for attribute, prop in (
            ("title-path", "titleField"),
            ("detail-path", "detailField"),
            ("state-path", "stateField"),
        ):
            field = node.attributes.get(attribute, "").strip()
            if field:
                result[prop] = field
    elif node.tag == "ui-comparison":
        result.update(
            component=SEMANTIC_COMPONENTS[node.tag],
            columns=_semantic_value(node, "columns", data),
            caption=_semantic_value(node, "caption", data),
        )
    else:
        kind = _chart_kind(node)
        # Both field names are always written out. seriesFields is required by every chart
        # contract, and ``_fill_series_paths`` has put series-paths on every chart that
        # reaches this point: no renderer works the series out for itself.
        result.update(
            component=CHART_COMPONENTS[kind],
            title=_semantic_value(node, "title", data),
            caption=_semantic_value(node, "caption", data),
            accessibility={"label": _semantic_value(node, "title", data) or "Data chart"},
            labelField=_chart_fields(node, "label-path", "label")[0],
            seriesFields=_compiled_series_fields(node),
            seriesLabels=_chart_series_labels(node, data),
            unit=_semantic_value(node, "unit", data) if _takes_unit(kind) else None,
            summary=_semantic_value(node, "summary", data),
        )
        if kind in {"pie", "donut"}:
            # The kind is what decides whether the ring has a hole; there is no
            # separate authoring attribute to spend on it.
            result["variant"] = kind
        else:
            for attribute in ("variant", "orientation"):
                # Only the contracts that declare these accept them; a look the routed
                # component cannot draw was already reported as a validation warning.
                value = (node.attributes.get(attribute) or "").strip().lower()
                if value and _accepts_presentation(kind, attribute, value):
                    result[attribute] = value
    return {key: value for key, value in result.items() if value is not None}


def _compiled_series_fields(node: AuthoringNode) -> list[str]:
    """The chart's series, which the author wrote or ``_fill_series_paths`` settled."""
    if "series-paths" not in node.attributes:
        # _validate_charts rejects such a chart first; a default here would be a guess.
        raise ValueError("<ui-chart> has no series-paths; name the number fields to draw.")
    return _chart_fields(node, "series-paths", "value")


def _chart_series_labels(node: AuthoringNode, data: dict[str, Any]) -> Any:
    """The legend names: a literal list, or the binding the author wrote.

    A bound array stays bound, because ``seriesLabels`` is a DynamicValue in every Atlas
    chart contract and all three renderers resolve it before reading the list. Flattening
    it here would drop the Host's ability to relabel a series with ``updateDataModel``.
    """
    raw = node.attributes.get("series-labels")
    if raw is None:
        return None
    if raw.strip().startswith("{$"):
        return _semantic_value(node, "series-labels", data)
    return [label.strip() for label in raw.split(",") if label.strip()] or None


def _compile_components(
    root: AuthoringNode,
    request: WidgetSurfaceRequest,
    candidate_set: frozenset[str] | None,
    notes: list[tuple[str, str]] | None = None,
    limits: WidgetCompileLimits = WIDGET_COMPILE_LIMITS,
    nodes_before: int = 0,
    prepared_roots: list[AuthoringNode] | None = None,
    omitted_blocks: list[dict[str, Any]] | None = None,
    actions: HostActions | None = None,
    action_data: Any = MISSING,
    chart_windows: dict[str, int] | None = None,
    filled_text: dict[str, Any] | None = None,
) -> list[dict[str, Any]]:
    """``actions`` are ``widget_host_actions(request)``, passed in when the caller has them.

    ``chart_windows`` receives, for each chart component with ``window="last:N"``, its ID
    and N, for ``project_widget_data`` to copy only those rows into the runtime data.

    ``filled_text`` reads misspelt paths and texts with paths inside them (``filled_text.py``),
    and receives the recipe of those texts, for the caller to fill the data it projects. Without
    it every path is read as written and fills its attribute: a Report has no such texts, and a
    refresh compiles a tree in which both are already read.
    """
    # A bare `$/path` that exists in the data is read as the binding it names before any
    # rule here looks at the tree, so `source="$/rows"` still meets the chart and table
    # limits below. Foundation reads it the same way when it compiles the tree.
    root = read_bare_pointers(root, request.data, strict_tools=not request._report_projection)
    if filled_text is not None:
        root = read_misspelt_paths(root, request.data)
    # Then "do not draw what is empty": a component with nothing to show is gone before
    # any other rule looks at the tree, so no later check reports it as a defect.
    root = _skip_empty_blocks(root, request.data, frozenset(request.required_actions), notes, omitted_blocks)
    if filled_text is not None:
        root, recipe = read_filled_text(root, request.data, request.allowed_actions, request.locale)
        if recipe is not None:
            filled_text.update(recipe)
            request = request.model_copy(update={"data": fill_text(request.data, recipe)})
    root = _fill_series_paths(root, request.data)
    _validate_charts(
        root, request.data, notes, limits.max_bar_rows, windows=not request._report_projection
    )
    _validate_comparisons(root, request.data, limits.max_comparison_rows)
    # Preserve the legacy frame migration before the shared compiler assigns IDs.
    if (
        request.chrome.frame == "card"
        and len(root.children) == 1
        and root.children[0].tag == "ui-card"
        and (root.children[0].attributes.get("tone") or "default") == "default"
    ):
        root = root.model_copy(update={"children": root.children[0].children})
    if prepared_roots is not None:
        prepared_roots.append(root)
    for node in _walk(root):
        if node.tag == "ui-host":
            # A Host prop named icon holds the Host's own value, not an Atlas icon name.
            continue
        for name in ("icon", "leading-icon", "trailing-icon") + (
            ("name",) if node.tag == "ui-icon" else ()
        ):
            _icon(node, name, candidate_set)
        if node.tag == "ui-metric-group" or (
            node.tag == "ui-result-list" and node.attributes.get("icon-path")
        ):
            source = node.attributes.get("source", "").strip()
            source_pointer = source[2:-1] if source.startswith("{$") and source.endswith("}") else ""
            source_pointer = "" if source_pointer == "/" else source_pointer
            rows = read_source(request.data, source_pointer)
            field = (
                "icon" if node.tag == "ui-metric-group" else node.attributes["icon-path"].strip()
            )
            if isinstance(rows, list):
                for index, row in enumerate(rows):
                    icon = row.get(field) if isinstance(row, dict) else None
                    # Text is checked here against Atlas and this request's icon candidates.
                    # Foundation refuses a result-list icon that is present but not text, at
                    # the same place; a metric row's icon is checked only here.
                    if icon is None or (node.tag == "ui-result-list" and not isinstance(icon, str)):
                        continue
                    icon_path = f"{source_pointer}/{index}/" + field.replace("~", "~0").replace("/", "~1")
                    if not isinstance(icon, str):
                        raise AuthoringCompileError(
                            "component_value_invalid",
                            icon_path,
                            f"<{node.tag}> item {index} icon must be text naming an Atlas icon.",
                        )
                    _validated_icon(
                        icon,
                        context=f"<{node.tag}> item {index} icon",
                        allowed_icon_names=candidate_set,
                        source_path=icon_path,
                    )
    actions = actions if actions is not None else widget_host_actions(request)
    component_origins: dict[str, AuthoringNode] = {}
    components = compile_widget_components(
        AuthoringDocument(format=WIDGET_LPML_FORMAT, root=root),
        data=request.data,
        actions=actions,
        icon_names=ICON_NAMES,
        component_origins=component_origins,
        nodes_before=nodes_before,
        capabilities=request.render_capabilities,
        action_data=action_data,
        host_components=request.host_components,
    )
    max_components = limits.max_nodes
    if max_components is not None and len(components) > max_components:
        raise ValueError(
            f"Widget uses {len(components)} components; the hard limit is {max_components}."
        )
    capabilities = {action.name: action for action in request.allowed_actions}
    for index, component in enumerate(components):
        node = component_origins[component["id"]]
        if component["component"] == "lp.chart-elements":
            component = _semantic_component(component, node, request.data)
            components[index] = component
            window = chart_window(node) if node.tag == "ui-chart" else None
            if window is not None and chart_windows is not None:
                chart_windows[component["id"]] = window
        name = component["component"]
        if is_host_component(name):
            # A Host node keeps its declared fallback; its events carry the same action
            # metadata a catalog button's do.
            for action in component.get("actions", {}).values():
                _attach_action_metadata(action["event"], capabilities, request)
            continue
        if name == "lp.icon":
            component.pop("accessibility", None)
        if name == "lp.stat" and not isinstance(component["value"], dict):
            # The private renderer has always received stat literals as strings.
            component["value"] = node.attributes["value"].strip()
        if name not in {"lp.stack", "lp.card", "lp.grid", "lp.divider"}:
            component["fallback"] = (
                {"strategy": "hide"}
                if name in {"lp.icon", "lp.chip"}
                else {"strategy": "replace_with_text", "text": "Content unavailable."}
            )
        if name == "lp.input-field" and "leadingIcon" not in component:
            icon = {"email": "mail", "tel": "phone", "url": "link", "date": "calendar"}.get(
                component["inputType"]
            )
            if icon:
                component["leadingIcon"] = icon
        component["component"] = _BASE_COMPONENT_NAMES.get(name, name)
        action_key = "submitAction" if "submitAction" in component else "tapAction"
        if action_key in component:
            _attach_action_metadata(component[action_key]["event"], capabilities, request)
    return components


def _attach_action_metadata(
    event: dict[str, Any],
    capabilities: dict[str, WidgetActionCapability],
    request: WidgetSurfaceRequest,
) -> None:
    action = capabilities[event["name"]]
    metadata: dict[str, Any] = {
        "handler": action.handler,
        "risk": action.risk,
        "loadingBehavior": action.loading_behavior,
        "invokesModel": action.invokes_model,
    }
    if request.benchmark_id:
        metadata["benchmarkId"] = request.benchmark_id
    event["context"]["_littlepress"] = metadata


def _style_pack(style_ref: str) -> str:
    return style_ref if style_ref in style_pack_choices() else "neutral"


def _uses_function_call(value: Any) -> bool:
    if isinstance(value, dict):
        if isinstance(value.get("call"), str) and isinstance(value.get("args"), dict):
            return True
        return any(_uses_function_call(child) for child in value.values())
    if isinstance(value, list):
        return any(_uses_function_call(child) for child in value)
    return False


def _required_renderer_capabilities(
    components: list[dict[str, Any]],
) -> list[str]:
    uses_integer_profile = any(
        component.get("component") == "LPInputField_Default"
        and component.get("validation") == "integer"
        for component in components
    )
    if uses_integer_profile or _uses_function_call(components):
        return [LOCAL_CALCULATION_CAPABILITY]
    return []


def _surface_contract(
    request: WidgetSurfaceRequest,
    workflow_version: str,
    surface_id: str,
    *,
    title: str | None = None,
    required_capabilities: Collection[str] = (),
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    title = title if title is not None else _title_from_data(request)
    style_pack = _style_pack(request.style_ref)
    preset = f"widget_{request.footprint}"
    renderer_hints: dict[str, Any] = {
        "surfaceTitle": title,
        "surfaceType": "chat_widget",
        "language": request.locale,
        "mode": "system",
        "flowModel": "widget",
        "pageFormatPreset": preset,
        "footprint": request.footprint,
        "widgetState": request.state,
        "frame": request.chrome.frame,
        "sectionDividers": request.chrome.section_dividers,
        "itemDividers": request.chrome.item_dividers,
    }
    if required_capabilities:
        renderer_hints["requiredCapabilities"] = list(required_capabilities)
    manifest = build_release_manifest(
        surface_id=surface_id,
        title=title,
        surface_type="chat_widget",
        language=request.locale,
        project_id=request.project_id,
        source_content_id=request.benchmark_id or surface_id,
        style_pack=style_pack,
        style_pack_hint=request.style_ref,
        mode="system",
        flow_model="widget",
        page_format_preset=preset,
        catalog_id=LITTLEPRESS_CATALOG_ID,
        catalog_version=CATALOG_VERSION,
        style_pack_version=STYLE_PACK_VERSION,
        generated_at=iso_now(),
    )
    page_format = {
        "axis": "widget",
        "preset": preset,
        "orientation": "responsive",
        "aspectWidth": 1,
        "aspectHeight": 1,
        "spreadPolicy": "single",
        "pageScrollable": True,
        "allowsScrollableComponents": True,
    }
    return renderer_hints, manifest, page_format


def _validate_widget_kpi_bindings(
    root: AuthoringNode, data: Any, *, answer_tables_key: str | None = None,
) -> None:
    """Keep answer snapshots in tables/text and every KPI on original business JSON."""
    snapshot_path = f"/{answer_tables_key}" if answer_tables_key is not None else None
    for node in _walk(read_bare_pointers(root, data, strict_tools=True)):
        if snapshot_path is not None and node.tag not in {"ui-comparison", "ui-title", "ui-text", "ui-caption"}:
            for name, value in node.attributes.items():
                if name in {"label", "unit", "title", "heading", "caption", "summary", "a11y-label"}:
                    continue
                binding = value.strip()
                pointer = binding[2:-1].strip() if binding.startswith("{$") and binding.endswith("}") else binding
                if pointer == snapshot_path or pointer.startswith(snapshot_path + "/"):
                    raise ValueError(
                        "Answer-table snapshots can supply comparison cells and explanatory text; "
                        "use original business JSON for metric values, charts, controls and template sources."
                    )
        if node.tag == "ui-stat":
            value = node.attributes.get("value", "").strip()
            if not (
                value.startswith("{$") and value.endswith("}")
                or value.startswith("{@") and value.endswith("}")
            ):
                raise ValueError("Widget ui-stat.value must bind a JSON leaf or named calculation; use ui-text for narrative conclusions.")


class UnexpectedCompileError(RuntimeError):
    """The Widget compiler failed in a way no rule explains: a bug, not the model's or the
    caller's mistake, so it is neither repaired nor retried. The cause stays chained for the
    server log; its message may hold request material and is never shown to the caller.
    """


_Arguments = ParamSpec("_Arguments")


def _crash_as_unexpected(
    compile: Callable[_Arguments, dict[str, Any]],
) -> Callable[_Arguments, dict[str, Any]]:
    """Rule failures stay ``ValueError`` (the repair round reads them) and markup that does
    not parse stays a ``SyntaxError``; anything else becomes ``UnexpectedCompileError``."""

    @wraps(compile)
    def run(*args: _Arguments.args, **kwargs: _Arguments.kwargs) -> dict[str, Any]:
        try:
            return compile(*args, **kwargs)
        except (ValueError, SyntaxError):
            raise
        except Exception as exc:
            raise UnexpectedCompileError("The Widget compiler failed unexpectedly.") from exc

    return run


@_crash_as_unexpected
def compile_widget(
    request: WidgetSurfaceRequest,
    widget_lpml: str,
    workflow_version: str,
    allowed_icon_names: Collection[str] | None = None,
    *,
    limits: WidgetCompileLimits | None = None,
    surface_id: str | None = None,
    nodes_before: int = 0,
    project_data: bool = True,
    include_surface_artifact: bool = False,
) -> dict[str, Any]:
    """Compile one Widget.

    ``limits`` defaults to the Chat Widget's (``WIDGET_COMPILE_LIMITS``); a Flow Report
    body passes its own.

    ``surface_id`` replaces the id hashed from the request (``widget_surface_id``). A Flow
    Report passes the id of its data before chart rows were added, so a streamed partial
    and the final body keep one surface id although they hold different chart rows.

    ``nodes_before`` numbers the root's children as if that many nodes came before them
    (Foundation's ``compile_widget_components``). A streamed Flow Report compiles each
    finished section on its own this way, and the section gets the component ids it has in
    the whole body.
    """
    candidate_set = frozenset(allowed_icon_names) if allowed_icon_names is not None else None
    if candidate_set is not None:
        invalid_candidates = sorted(candidate_set - ICON_NAMES)
        if invalid_candidates:
            raise ValueError(
                "Icon candidate set contains names outside Atlas: "
                + ", ".join(invalid_candidates[:5])
            )
    limits = limits or WIDGET_COMPILE_LIMITS
    surface_id = surface_id or widget_surface_id(request)
    business_data = request.data
    materials = prepare_answer_tables(request, max_rows=limits.max_comparison_rows) if project_data else None
    if materials is not None:
        request = materials.request
    notes: list[tuple[str, str]] = []
    root = _drop_repeated_buttons(
        _drop_host_action_buttons(
            parse_widget_lpml(widget_lpml, limits.authoring()), request.required_actions, notes
        ),
        notes,
    )
    _validate_action_contract(root, request)
    prepared_roots: list[AuthoringNode] = []
    omitted_blocks: list[dict[str, Any]] = []
    actions = widget_host_actions(request)
    chart_windows: dict[str, int] = {}
    filled_text: dict[str, Any] = {}
    components = _compile_components(
        root,
        request,
        candidate_set,
        notes,
        limits,
        nodes_before=nodes_before,
        prepared_roots=prepared_roots,
        omitted_blocks=omitted_blocks,
        actions=actions,
        action_data=business_data,
        chart_windows=chart_windows,
        # Report owns its projection, so only a Widget has text to fill.
        filled_text=filled_text if project_data else None,
    )
    business_data = fill_text(business_data, filled_text)
    projection_plan: dict[str, Any] = {}
    runtime_data = request.data
    # Report owns its projection; only Widget runtime data is projected here.
    if project_data:
        _validate_widget_kpi_bindings(root, request.data, answer_tables_key=materials.key if materials else None)
    if project_data:
        components = inline_answer_tables(components, request.data, materials.key if materials else None)
        projection = project_widget_data(
            business_data, components, actions, chart_windows=chart_windows
        )
        components = projection.components
        runtime_data = projection.data
        projection_plan = projection.plan
        projection_plan["validation"] = {
            "omitted_blocks": omitted_blocks,
            "root": prepared_roots[0].model_dump(mode="json"),
            "allowed_icon_names": sorted(candidate_set) if candidate_set is not None else None,
        }
        if filled_text:
            projection_plan["validation"]["filled_text"] = filled_text
        if request.host_components:
            # A refresh checks Host props against the declarations this card was compiled
            # with, not whatever the refreshing request declares.
            projection_plan["validation"]["host_components"] = [
                declaration.model_dump(mode="json") for declaration in request.host_components
            ]
        if materials is not None and materials.key is not None:
            projection_plan["validation"]["answer_tables_key"] = materials.key
            projection_plan["validation"]["answer_tables_inline"] = True
    visible_title = "Widget"
    for component in components:
        if component.get("component") == "LPText_Default" and component.get("role") == "title":
            value = component.get("text")
            if isinstance(value, dict) and isinstance(value.get("path"), str):
                if not value["path"].startswith("/"):
                    continue  # A title in a ui-list row names its item, not the widget.
                value = resolve_json_pointer({"data": runtime_data}, value["path"])
            if isinstance(value, str) and value.strip():
                visible_title = value.strip()[:160]
                break
    renderer_hints, manifest, page_format = _surface_contract(
        request,
        workflow_version,
        surface_id,
        title=visible_title if project_data else None,
        required_capabilities=_required_renderer_capabilities(components),
    )
    data_model = {
        "data": runtime_data,
        "runtimeState": {"widgetState": request.state},
        "meta": {"benchmarkId": request.benchmark_id},
    }
    artifact = compile_surface_ir(
        SurfaceIR(
            contract_version=CONTRACT_VERSION,
            surface_id=surface_id,
            catalog=CatalogReference(id=LITTLEPRESS_CATALOG_ID, version=CATALOG_VERSION),
            renderer_hints=renderer_hints,
            components=components,
            data_model=data_model,
            authoring=WIDGET_LPML_FORMAT,
        ),
        request_id=request.benchmark_id or surface_id,
        run_id=f"compile.{surface_id}",
        artifact_id=f"artifact.{surface_id}.0",
        source=ArtifactSource(id="littlepress.generation-core", version=workflow_version),
        host_components=request.host_components or None,
    )
    artifact_payload = artifact.model_dump(mode="json")
    authoring: dict[str, Any] = {
        "profile": "elemental-authoring/a2ui-runtime",
        "footprint": request.footprint,
        "state": request.state,
    }
    # Only present when something was dropped, skipped or removed, so a clean compile keeps
    # the bundle it has always produced and the 42 baked presets stay byte-identical. Each
    # entry carries its own code because each kind is a different fact: a look that was
    # not drawable, a block of data that was not there, a button repeated further down.
    if notes:
        authoring["notes"] = [{"code": code, "message": message} for code, message in notes]
    bundle: dict[str, Any] = {
        "_projection_plan": projection_plan,
        "protocol": artifact_payload["protocol"],
        "messages": artifact_payload["messages"],
        "catalog_id": artifact.catalog.id,
        "page_format": page_format,
        "release_manifest": manifest,
        "authoring": authoring,
    }
    if include_surface_artifact:
        # The debug workflow needs the exact pinned artifact that this compile already
        # produced. Ordinary compiler callers keep the long-standing A2UI bundle shape.
        bundle["_surface_artifact"] = artifact_payload
    return bundle


def loading_widget_bundle(request: WidgetSurfaceRequest, workflow_version: str) -> dict[str, Any]:
    surface_id = widget_surface_id(request)
    hints, manifest, page_format = _surface_contract(request, workflow_version, surface_id)
    data_model = {
        "data": {
            "label": "Preparing widget",
            "title": "Organizing the result",
            "detail": "Choosing components and validating bindings...",
        },
        "runtimeState": {"widgetState": "loading"},
    }
    components: list[dict[str, Any]] = [
        {
            "id": "root",
            "component": "LPStack_Default",
            "axis": "vertical",
            "gap": "md",
            "align": "stretch",
            "justify": "start",
            "wrap": False,
            "children": ["loading_state"],
        },
        {
            "id": "loading_state",
            "component": ASYNC_STATE_COMPONENT,
            "state": "loading",
            "title": {"path": "/data/title"},
            "detail": {"path": "/data/detail"},
        },
    ]
    hints["widgetState"] = "loading"
    return {
        "protocol": protocol_descriptor(),
        "messages": [
            build_create_surface(
                surface_id=surface_id,
                catalog_id=LITTLEPRESS_CATALOG_ID,
                renderer_hints=hints,
                components=components,
                data_model=data_model,
            )
        ],
        "catalog_id": LITTLEPRESS_CATALOG_ID,
        "page_format": page_format,
        "release_manifest": manifest,
    }


def error_widget_messages(request: WidgetSurfaceRequest) -> list[dict[str, Any]]:
    """Replace the stable loading component with a user-safe failure state."""

    surface_id = widget_surface_id(request)
    return [
        {
            "version": "v1.0",
            "updateComponents": {
                "surfaceId": surface_id,
                "components": [
                    {
                        "id": "loading_state",
                        "component": ASYNC_STATE_COMPONENT,
                        "state": "error",
                        "title": "Could not build this widget",
                        "detail": "The tool result is intact. Check the input or try again.",
                    }
                ],
            },
        },
        {
            "version": "v1.0",
            "updateDataModel": {
                "surfaceId": surface_id,
                "path": "/runtimeState/widgetState",
                "value": "error",
            },
        },
    ]


def incremental_messages(final_bundle: dict[str, Any]) -> list[dict[str, Any]]:
    create = final_bundle["messages"][0]["createSurface"]
    surface_id = str(create["surfaceId"])
    return [
        {
            "version": "v1.0",
            "updateComponents": {"surfaceId": surface_id, "components": create["components"]},
        },
        {
            "version": "v1.0",
            "updateDataModel": {"surfaceId": surface_id, "path": "/", "value": create["dataModel"]},
        },
    ]


__all__ = [
    "ASYNC_STATE_COMPONENT",
    "GENERATED_COMPONENTS",
    "WIDGET_COMPILE_LIMITS",
    "WIDGET_MAX_BAR_ROWS",
    "WIDGET_MAX_COMPARISON_ROWS",
    "WidgetCompileLimits",
    "comparison_row_problem",
    "compile_widget",
    "error_widget_messages",
    "UnexpectedCompileError",
    "incremental_messages",
    "loading_widget_bundle",
    "parse_widget_lpml",
    "widget_surface_id",
]
