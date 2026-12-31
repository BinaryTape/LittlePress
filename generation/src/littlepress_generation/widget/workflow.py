from __future__ import annotations

import re

from collections.abc import Collection
from math import isfinite
from time import perf_counter
from typing import Any
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

from pydantic import ValidationError

from littlepress_contracts.contracts import SurfaceArtifact
from littlepress_generation.a2ui.contract import release_manifest_of
from littlepress_contracts.catalog import (
    catalog_core_icon_names,
    catalog_icon_manifest_hash,
    catalog_icon_version,
)
from littlepress_generation.config import InferenceSettings
from littlepress_generation.diagnostics import DiagnosticEmitter
from littlepress_generation.harness.models import (
    GuardrailWarning,
    RunTrace,
    UsageRecord,
    sum_reasoning_tokens,
)
from littlepress_atlas import IconMatchRequest, IconMatchResult, build_icon_query, match_icons
from littlepress_generation.providers.errors import (
    TRUNCATION_REMEDIATION,
    ProviderOutputTruncated,
    billed_usage,
    carry_billed_usage,
)
from littlepress_generation.providers.model_client import (
    ProviderRunResult,
    ProviderTextResult,
    TextGenerationClient,
    truncated_before_any_text,
)
from littlepress_generation.providers.run_calls import Cancellation, RunCancelled
from littlepress_generation.providers.parsing import extract_widget_lpml
from littlepress_generation.providers.registry import build_surface_authoring_client
from littlepress_generation.surface.models import ValidationReport
from littlepress_generation.surface.policy import evaluate_publish_policy
from littlepress_generation.surface.qa import qa_report_for_a2ui
from littlepress_generation.surface.validation import validate_a2ui

from littlepress_contracts.catalog import LOCAL_CALCULATION_CAPABILITY
from littlepress_generation.lpml import AuthoringCompileError

from .compiler import WIDGET_COMPILE_LIMITS, WidgetCompileLimits, _compile_components, parse_widget_lpml, compile_widget, numeric_fields_in_every_row
from .models import (
    WidgetActionCapability,
    WidgetCompileRequest,
    WidgetSurfaceOutput,
    WidgetSurfaceRequest,
)
from .prompts import (
    widget_developer_prompt,
    widget_repair_prompt,
    widget_user_prompt,
)


def _elapsed_ms(started: float) -> int:
    return max(0, round((perf_counter() - started) * 1_000))


def _icon_request_for_surface(request: WidgetSurfaceRequest) -> IconMatchRequest:
    return IconMatchRequest(
        intent=request.question,
        tool_result=request.data if isinstance(request.data, dict) else {"data": request.data},
        action_names=tuple(action.name for action in request.allowed_actions),
        action_labels=tuple(action.label for action in request.allowed_actions),
        locale=request.locale,
    )


def _safe_icon_match(
    request: IconMatchRequest,
) -> tuple[IconMatchResult, list[GuardrailWarning]]:
    try:
        return match_icons(request), []
    except Exception as error:
        query = build_icon_query(request)
        fallback = IconMatchResult(
            catalog_version=catalog_icon_version(),
            manifest_hash=catalog_icon_manifest_hash(),
            core=catalog_core_icon_names(),
            contextual=(),
            elapsed_ms=0,
            strategy="core-only:matcher-fallback",
            vector_status="failed",
            query_fingerprint=query.fingerprint,
        )
        warning = GuardrailWarning(
            code="icon_matcher_fallback",
            message=f"Contextual icon matching failed; authoring received core icons only: {error}",
            severity="warning",
        )
        return fallback, [warning]


def _icon_trace(icon_match: IconMatchResult) -> dict[str, object]:
    return {
        "catalog_version": icon_match.catalog_version,
        "manifest_hash": icon_match.manifest_hash,
        "core": list(icon_match.core),
        "contextual": [
            {
                "name": candidate.name,
                "score": candidate.score,
                "matched_terms": list(candidate.matched_terms),
                "source": candidate.source,
                "meaning": candidate.meaning,
                "usage_roles": list(candidate.usage_roles),
            }
            for candidate in icon_match.contextual
        ],
        "retrieved_names": list(icon_match.retrieved_names),
        "strategy": icon_match.strategy,
        "elapsed_ms": round(icon_match.elapsed_ms, 3),
        "query_encode_ms": (
            round(icon_match.query_encode_ms, 3) if icon_match.query_encode_ms is not None else None
        ),
        "matrix_scan_ms": (
            round(icon_match.matrix_scan_ms, 3) if icon_match.matrix_scan_ms is not None else None
        ),
        "vector_status": icon_match.vector_status,
        "vector_provider": icon_match.vector_provider,
        "vector_model": icon_match.vector_model,
        "query_fingerprint": icon_match.query_fingerprint,
    }


def _combine_usage(*runs: ProviderRunResult) -> UsageRecord:
    usages = [run.usage for run in runs]
    provider = next((usage.provider for usage in usages if usage.provider != "stub"), "stub")
    model = next((usage.model for usage in usages if usage.model != "stub"), "stub")
    return UsageRecord(
        provider=provider,
        model=model,
        input_tokens=sum(usage.input_tokens for usage in usages),
        cached_input_tokens=sum(usage.cached_input_tokens for usage in usages),
        cache_write_input_tokens=sum(
            usage.cache_write_input_tokens for usage in usages
        ),
        output_tokens=sum(usage.output_tokens for usage in usages),
        reasoning_tokens=sum_reasoning_tokens(usages),
        estimated_cost_usd=sum(usage.estimated_cost_usd for usage in usages),
    )


def _run_usage(runs: list[ProviderRunResult], failed: UsageRecord | None) -> UsageRecord:
    """The calls that completed plus the failed one, when it reported any usage."""

    billed = [*runs, ProviderRunResult(usage=failed)] if failed is not None else runs
    return _combine_usage(*billed)


def _note_metadata(report: ValidationReport) -> dict[str, object]:
    """The report's notes, repeated in the trace so a run can be read back.

    Each kind keeps its own key, because "this look could not be drawn" and "this block
    of data was not there" are read for different reasons. Absent when there are none,
    so a clean compile keeps the trace it has always written and the baked presets stay
    byte-identical.
    """
    keys = {
        "authoring_property_dropped": "dropped_properties",
        "empty_data_component_skipped": "skipped_components",
        "repeated_action_button_removed": "removed_buttons",
        "host_action_button_removed": "removed_buttons",
    }
    grouped: dict[str, list[str]] = {}
    for note in report.notes:
        grouped.setdefault(keys.get(note.code, "notes"), []).append(note.message)
    return dict(grouped)


def _stamp_governance(a2ui: dict[str, Any], status: str, warnings: list[str]) -> None:
    manifest = release_manifest_of(a2ui)
    validation = manifest.get("validation") if manifest else None
    if not isinstance(validation, dict):
        return
    validation["status"] = {
        "pass": "passed",
        "warning": "passed_with_warnings",
        "fail": "failed",
    }.get(status, "failed")
    validation["warnings"] = warnings


def _binding(pointer: str) -> str:
    return "{$/" + pointer.lstrip("/") + "}"


_TIME_LABEL = re.compile(
    r"^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:\s+\d{2,4})?$"
    r"|^\d{4}(?:[-/.]\d{1,2}){0,2}$"
    r"|^\d{1,2}[-/.]\d{1,2}$"
    r"|^(?:q[1-4]|w\d{1,2}|h[12])(?:\s*\d{2,4})?$"
    r"|^(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*$"
    r"|^\d{1,4}\s*[年月日周]$|^[周星]期?[一二三四五六日天]$",
    re.IGNORECASE,
)


def _labels_read_as_time(series: list[Any]) -> bool:
    """Whether a series is ordered in time, which is what a line chart promises.

    The offline engine used to decide line versus bar from the plan's recipe label.
    It now reads the data: every label must look like a date, month, quarter,
    week or weekday. Categories such as cost centres stay bars.
    """

    labels = [str(item.get("label", "")).strip() for item in series if isinstance(item, dict)]
    return len(labels) >= 2 and all(_TIME_LABEL.match(label) for label in labels)


_OFFLINE_MAX_SERIES = 4


def _is_chart_number(value: Any) -> bool:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return False
    # An integer too large for a float (``10**401`` parses from JSON) is not a number here,
    # and isfinite would raise on it.
    try:
        return isfinite(value)
    except OverflowError:
        return False


def _numeric_series_fields(rows: list[Any]) -> list[str]:
    """The fields the offline engine may draw, in the order the first row shows them.

    Only a field that holds a number in *every* row qualifies. Reading the intersection
    rather than the first row alone keeps the generated markup compilable: a field that
    one row is missing is a compile error, never a padded zero. The compiler fills an
    omitted ``series-paths`` from the same candidates.
    """

    return numeric_fields_in_every_row(rows)[:_OFFLINE_MAX_SERIES]


def _offline_series_labels(data: dict[str, Any], count: int) -> list[str] | None:
    """Readable series names the fixture supplied, or None to fall back to field names.

    ``series_labels`` is an offline-engine convention like the ``series`` key itself: it
    only serves the free test path and never reaches the public request contract. A label
    carrying a comma would split into two names, so such a list is dropped whole.
    """

    labels = data.get("series_labels")
    if not isinstance(labels, list) or len(labels) != count:
        return None
    if not all(isinstance(label, str) and label.strip() and "," not in label for label in labels):
        return None
    return [label.strip() for label in labels]


#: Area charts take at most three bands; past that the stack stops being readable.
_OFFLINE_MAX_AREA_SERIES = 3
#: A scatter reads x, y and an optional bubble size, in that order.
_OFFLINE_MAX_SCATTER_SERIES = 3
#: A radar overlays at most two faces.
_OFFLINE_MAX_RADAR_SERIES = 2


def _offline_values_normalised(rows: list[Any], fields: list[str]) -> bool:
    """Every named value sits in 0-1, which is the only scale a radar axis draws."""
    return all(
        _is_chart_number(row.get(field)) and 0 <= row[field] <= 1
        for field in fields
        for row in rows
        if isinstance(row, dict)
    )


def _offline_values_non_negative(rows: list[Any], fields: list[str]) -> bool:
    return all(
        _is_chart_number(row.get(field)) and row[field] >= 0
        for field in fields
        for row in rows
        if isinstance(row, dict)
    )


def _offline_values_divide(rows: list[Any], fields: list[str]) -> bool:
    """Non-negative and not all zero: a whole that can actually be cut into parts."""
    if not _offline_values_non_negative(rows, fields):
        return False
    return any(
        isinstance(row, dict) and _is_chart_number(row.get(field)) and row[field] > 0
        for field in fields
        for row in rows
    )


def _offline_chart(
    data: dict[str, Any],
    key: str,
    kind: str,
    fields: list[str],
    variant: str | None,
) -> str:
    """One mapped ``<ui-chart>`` built from an offline convention key.

    The engine names the fields it read, exactly as a model would, so the offline path
    exercises the same compiler checks as a real generation instead of a shortcut.
    """

    attributes = [f'source="{_binding(key)}"', f'kind="{kind}"']
    if variant:
        attributes.append(f'variant="{variant}"')
    attributes.extend(['label-path="label"', f'series-paths="{",".join(fields)}"'])
    labels = _offline_series_labels(data, len(fields))
    if labels:
        attributes.append(f'series-labels="{escape(",".join(labels))}"')
    if isinstance(data.get("chart_title"), str) and data["chart_title"].strip():
        attributes.append(f'title="{_binding("chart_title")}"')
    if isinstance(data.get("chart_unit"), str) and data["chart_unit"].strip():
        attributes.append(f'unit="{escape(data["chart_unit"].strip())}"')
    attributes.append(f'summary="{_binding("summary") if "summary" in data else ""}"')
    attributes.append(
        f'caption="{_binding("chart_caption") if "chart_caption" in data else ""}"'
    )
    return f'    <ui-chart {" ".join(attributes)} />'


# Fixed labels for the deterministic quote card. Business labels such as the discount
# options stay in the Host data and are not translated here.
_QUOTE_COPY = {
    "zh": {
        "title": "报价",
        "unit_price": "单价",
        "quantity": "数量",
        "discount": "折扣",
        "subtotal": "原价",
        "saving": "优惠",
        "total": "总价",
    },
    "en": {
        "title": "Quote",
        "unit_price": "Unit price",
        "quantity": "Quantity",
        "discount": "Discount",
        "subtotal": "Original amount",
        "saving": "You save",
        "total": "Total",
    },
}


def _interactive_quote_lpml(locale: str) -> str:
    copy = _QUOTE_COPY["zh" if locale.lower().startswith("zh") else "en"]
    return (
        '<ui-surface state="success">'
        '<ui-compute name="quantity" function="parseInteger" value="{$/form/quantity}"/>'
        '<ui-compute name="rate" function="parseInteger" value="{$/form/discount_bps}"/>'
        '<ui-compute name="subtotal" function="multiply" '
        'left="{$/quote/unit_price_minor}" right="{@quantity}"/>'
        '<ui-compute name="discountedNumerator" function="multiply" '
        'left="{@subtotal}" right="{@rate}"/>'
        '<ui-compute name="discounted" function="divide" '
        'left="{@discountedNumerator}" right="10000"/>'
        '<ui-compute name="totalMinor" function="roundMinor" value="{@discounted}"/>'
        '<ui-compute name="saving" function="subtract" '
        'left="{@subtotal}" right="{@totalMinor}"/>'
        '<ui-compute name="unitPriceText" function="formatMoney" '
        'minor="{$/quote/unit_price_minor}" currency="{$/quote/currency}"/>'
        '<ui-compute name="subtotalText" function="formatMoney" '
        'minor="{@subtotal}" currency="{$/quote/currency}"/>'
        '<ui-compute name="savingText" function="formatMoney" '
        'minor="{@saving}" currency="{$/quote/currency}"/>'
        '<ui-compute name="totalText" function="formatMoney" '
        'minor="{@totalMinor}" currency="{$/quote/currency}"/>'
        f'<ui-title value="{copy["title"]}"/>'
        f'<ui-row gap="xs"><ui-text value="{copy["unit_price"]}"/>'
        '<ui-text value="{@unitPriceText}"/></ui-row>'
        f'<ui-input field-id="quantity" value="{{$/form/quantity}}" label="{copy["quantity"]}" '
        'input="text" validation="integer" min="1" max="9999" step="1" required="true"/>'
        f'<ui-select field-id="discount" value="{{$/form/discount_bps}}" '
        f'label="{copy["discount"]}" options="{{$/discount_options}}" required="true"/>'
        '<ui-row gap="sm" wrap="true">'
        f'<ui-stat value="{{@subtotalText}}" label="{copy["subtotal"]}"/>'
        f'<ui-stat value="{{@savingText}}" label="{copy["saving"]}"/>'
        f'<ui-stat value="{{@totalText}}" label="{copy["total"]}"/>'
        '</ui-row></ui-surface>'
    )


def _deterministic_form_markup(request: WidgetSurfaceRequest, action: WidgetActionCapability) -> str:
    """Compose typed fields without depending on a benchmark ID or domain."""
    root = ET.Element("ui-surface", {"state": request.state})
    data = request.data
    if "title" in data:
        ET.SubElement(root, "ui-title", {"value": _binding("title")})
    if "summary" in data:
        ET.SubElement(root, "ui-text", {"value": _binding("summary")})
    form = ET.SubElement(root, "ui-form", {"action": action.name, "submit-label": action.label})
    fields = data["fields"]
    groups = list(dict.fromkeys(str(field.get("tab", "Details")) for field in fields))
    tabs = ET.SubElement(form, "ui-tabs") if len(groups) > 1 else None
    parents = {group: ET.SubElement(tabs, "ui-tab", {"label": group}) if tabs is not None else form for group in groups}
    special = {"textarea", "select", "checkbox", "radio-group", "checkbox-group", "slider"}
    for index, field in enumerate(fields):
        kind = field["input"]
        tag = f"ui-{kind}" if kind in special else "ui-input"
        attrs = {"field-id": field["field_id"], "value": _binding(field["value_path"]),
                 "label": _binding(f"fields/{index}/label")}
        if tag == "ui-input":
            attrs["input"] = kind
            if field.get("validation"):
                attrs["validation"] = field["validation"]
        for key in ("min", "max", "step", "rows"):
            if key in field:
                attrs[key] = str(field[key])
        for key in ("required", "disabled"):
            if key in field:
                attrs[key] = str(field[key]).lower()
        if "options_path" in field:
            attrs["options"] = _binding(field["options_path"])
        for key in ("hint", "placeholder"):
            if key in field:
                attrs[key] = _binding(f"fields/{index}/{key}")
        ET.SubElement(parents[str(field.get("tab", "Details"))], tag, attrs)
    return ET.tostring(root, encoding="unicode")


def _offline_title(request: WidgetSurfaceRequest) -> str | None:
    """The binding for the card's heading, or None when the Host's data has no title.

    The order is the compiler's own for the surface title (``title``, ``header.title``,
    ``header.label``), so a tool result without a ``title`` still compiles instead of
    failing on a binding that does not exist (decided 2026-10-10). The intent is
    not written out instead: it is an instruction rather than a heading, and literal text
    such as ``{$`` in it would be read as markup.
    """
    data = request.data if isinstance(request.data, dict) else {}
    header = data.get("header")
    for pointer, value in (
        ("title", data.get("title")),
        ("header/title", header.get("title") if isinstance(header, dict) else None),
        ("header/label", header.get("label") if isinstance(header, dict) else None),
    ):
        if isinstance(value, str) and value.strip():
            return _binding(pointer)
    return None


def _deterministic_semantic_markup(request: WidgetSurfaceRequest) -> str:
    """Recipe fixture used by tests and the offline Playground provider.

    It keys off semantic data shapes rather than benchmark ids, so the same
    rule can render an unseen domain that honors the contract.
    """

    data = request.data
    item_action = next(
        (
            action
            for action in request.allowed_actions
            if any(binding.source == "item" for binding in action.payload_bindings.values())
            and action.risk != "high"
        ),
        None,
    )
    button_action = next(
        (
            action
            for action in request.allowed_actions
            if not any(binding.source == "item" for binding in action.payload_bindings.values())
        ),
        None,
    )
    fields = data.get("fields")
    if (button_action and isinstance(fields, list) and fields
            and all(isinstance(field, dict) and all(key in field for key in ("input", "field_id", "value_path", "label")) for field in fields)
            and any(field["input"] in {"textarea", "select", "checkbox", "radio-group", "checkbox-group", "slider"} for field in fields)):
        return _deterministic_form_markup(request, button_action)
    has_numeric_progress = isinstance(data.get("progress"), (int, float)) and not isinstance(
        data.get("progress"), bool
    )
    lines = [
        f'<ui-surface state="{request.state}">',
        '  <ui-column gap="md">',
    ]
    title = _offline_title(request)
    if "eyebrow" in data:
        lines.append(f'    <ui-kicker value="{_binding("eyebrow")}" tone="default" />')
    if "status" in data and not has_numeric_progress:
        # A status colour in the data is bound, so a data refresh recolours the chip along
        # with its words; a value the renderers do not know is drawn as `default`.
        status_tone = _binding("status_tone") if "status_tone" in data else "accent"
        lines.extend(
            [
                '    <ui-row gap="sm" align="center" justify="between" wrap="true">',
                *([f'      <ui-title value="{title}" role="title" />'] if title else []),
                f'      <ui-chip label="{_binding("status")}" tone="{status_tone}" />',
                "    </ui-row>",
            ]
        )
    elif title:
        lines.append(f'    <ui-title value="{title}" role="title" />')
    if "summary" in data:
        lines.append(f'    <ui-text value="{_binding("summary")}" />')
    if has_numeric_progress:
        # The bar prints the percentage itself, so a status that carries figures would repeat it.
        status = data.get("status")
        words_only = isinstance(status, str) and not any(char.isdigit() for char in status)
        label = f' label="{_binding("status")}"' if words_only else ""
        lines.append(f'    <ui-progress value="{_binding("progress")}" total="100"{label} />')
    if isinstance(data.get("metrics"), list):
        lines.append(
            f'    <ui-metric-group source="{_binding("metrics")}" '
            f'caption="{_binding("metric_caption") if "metric_caption" in data else ""}" />'
        )
    if isinstance(data.get("fields"), list):
        for index, field in enumerate(data["fields"]):
            if not isinstance(field, dict):
                continue
            field_id = field.get("field_id")
            value_path = field.get("value_path")
            input_type = field.get("input")
            validation = field.get("validation")
            icon = field.get("icon")
            if (
                not isinstance(field_id, str)
                or not field_id
                or not isinstance(value_path, str)
                or not value_path
                or not isinstance(input_type, str)
                or not input_type
                or not isinstance(validation, str)
                or not validation
            ):
                continue
            attrs = [
                f'field-id="{field_id}"',
                f'value="{_binding(value_path)}"',
                f'label="{_binding(f"fields/{index}/label")}"',
                f'input="{input_type}"',
                f'validation="{validation}"',
                f'required="{str(field.get("required") is True).lower()}"',
            ]
            if isinstance(icon, str) and icon:
                attrs.append(f'icon="{icon}"')
            if isinstance(field.get("hint"), str):
                attrs.append(f'hint="{_binding(f"fields/{index}/hint")}"')
            errors = data.get("errors")
            if isinstance(errors, dict) and field_id in errors:
                attrs.append(f'error="{_binding(f"errors/{field_id}")}"')
            lines.append(f'    <ui-input {" ".join(attrs)} />')
    if isinstance(data.get("items"), list):
        action_attr = f' action="{item_action.name}"' if item_action else ""
        icon_attr = (
            ' icon-path="icon"'
            if any(
                isinstance(item, dict) and isinstance(item.get("icon"), str)
                for item in data["items"]
            )
            else ""
        )
        lines.append(
            f'    <ui-result-list source="{_binding("items")}" id-path="id" title-path="title" '
            f'meta-path="meta"{icon_attr}{action_attr} />'
        )
    if isinstance(data.get("steps"), list):
        lines.append(f'    <ui-timeline source="{_binding("steps")}" />')
    if isinstance(data.get("series"), list):
        # Rules 1 and 2 are now one rule: bar and line both read named fields, so one
        # number per row is the single-series case of the same chart rather than a
        # second component. Time-like row labels promise a trend and stay a line;
        # anything else compares categories side by side. No usable numeric field means
        # no chart at all, the way every other offline rule declines rather than emitting
        # markup that cannot compile.
        fields = _numeric_series_fields(data["series"])
        if fields:
            chart_kind = "line" if _labels_read_as_time(data["series"]) else "bar"
            grouped = chart_kind == "bar" and len(fields) >= 2
            lines.append(
                _offline_chart(data, "series", chart_kind, fields, "grouped" if grouped else None)
            )
    if isinstance(data.get("shares"), list):
        # Rule 3: a short list of parts of one whole is what a pie is for. Several
        # numeric fields per row would be several pies, so only one field is read.
        rows = data["shares"]
        fields = _numeric_series_fields(rows)[:1]
        if fields and 2 <= len(rows) <= 6 and _offline_values_divide(rows, fields):
            lines.append(_offline_chart(data, "shares", "pie", fields, None))
    if isinstance(data.get("points"), list):
        # Rule 4: records carrying two or three numbers and a name are a cloud, not a
        # sequence. Time-like labels would promise an order the plot does not draw.
        rows = data["points"]
        fields = _numeric_series_fields(rows)[:_OFFLINE_MAX_SCATTER_SERIES]
        if len(fields) >= 2 and 2 <= len(rows) <= 24 and not _labels_read_as_time(rows):
            lines.append(_offline_chart(data, "points", "scatter", fields, None))
    if isinstance(data.get("scores"), list):
        # Rule 5: five or six normalised judgements is the radar's whole shape.
        rows = data["scores"]
        fields = _numeric_series_fields(rows)[:_OFFLINE_MAX_RADAR_SERIES]
        if fields and 5 <= len(rows) <= 6 and _offline_values_normalised(rows, fields):
            lines.append(_offline_chart(data, "scores", "radar", fields, None))
    if isinstance(data.get("gauges"), list):
        # Rule 7 (added with the radial chart): up to four non-negative amounts read
        # against each other, which is what the concentric tracks compare.
        rows = data["gauges"]
        fields = _numeric_series_fields(rows)[:1]
        if fields and 1 <= len(rows) <= 4 and _offline_values_divide(rows, fields):
            lines.append(_offline_chart(data, "gauges", "radial", fields, None))
    if isinstance(data.get("flows"), list):
        # Rule 6 (added with the area chart): a run of time-ordered records whose
        # numbers never go below zero is read as volume rather than as a shape, so it
        # gets an area. Several fields stack because they are parts of one total; one
        # field keeps the overlay geometry, which for a single band is the same picture.
        rows = data["flows"]
        fields = _numeric_series_fields(rows)[:_OFFLINE_MAX_AREA_SERIES]
        if (
            fields
            and 3 <= len(rows) <= 31
            and _labels_read_as_time(rows)
            and _offline_values_non_negative(rows, fields)
        ):
            lines.append(
                _offline_chart(
                    data, "flows", "area", fields, "stacked" if len(fields) > 1 else "overlay"
                )
            )
    if isinstance(data.get("columns"), list) and isinstance(data.get("rows"), list):
        lines.append(
            f'    <ui-comparison columns="{_binding("columns")}" rows="{_binding("rows")}" '
            f'caption="{_binding("comparison_caption") if "comparison_caption" in data else ""}" />'
        )
    if "disclosure" in data:
        lines.extend(
            [
                "    <ui-divider />",
                f'    <ui-caption value="{_binding("disclosure")}" />',
            ]
        )
    standalone_actions = [
        action
        for action in request.allowed_actions
        if not any(binding.source == "item" for binding in action.payload_bindings.values())
    ]
    if len(standalone_actions) == 1:
        action = standalone_actions[0]
        intent = "accent" if action.risk == "low" else "ink"
        lines.append(
            f'    <ui-button label="{action.label}" action="{action.name}" intent="{intent}" trailing-icon="arrow-right" />'
        )
    elif standalone_actions:
        # Several actions share one footer region; only the first carries emphasis.
        lines.append('    <ui-row gap="sm" align="center" justify="start" wrap="true">')
        for index, action in enumerate(standalone_actions):
            intent = ("accent" if action.risk == "low" else "ink") if index == 0 else "ghost"
            lines.append(f'      <ui-button label="{action.label}" action="{action.name}" intent="{intent}" />')
        lines.append("    </ui-row>")
    lines.extend(["  </ui-column>", "</ui-surface>"])
    return "\n".join(lines)


def _is_interactive_quote_request(request: WidgetSurfaceRequest) -> bool:
    """Recognize the fixed quote from public business data, not benchmark metadata."""

    if LOCAL_CALCULATION_CAPABILITY not in request.render_capabilities:
        return False
    data = request.data
    if not isinstance(data, dict):
        return False
    quote = data.get("quote")
    form = data.get("form")
    options = data.get("discount_options")
    return (
        isinstance(quote, dict)
        and "unit_price_minor" in quote
        and "currency" in quote
        and isinstance(form, dict)
        and "quantity" in form
        and "discount_bps" in form
        and isinstance(options, list)
        and all(
            isinstance(option, dict) and "label" in option and "value" in option
            for option in options
        )
    )


def _deterministic_markup(request: WidgetSurfaceRequest) -> str:
    """Read real source paths; semantic flat presets are only one supported shape."""
    from littlepress_generation.lpml import canonical_pointer, resolve_json_pointer, is_tool_array, MISSING
    data = request.data
    if _is_interactive_quote_request(request):
        return _interactive_quote_lpml(request.locale)
    if isinstance(data, dict) and any(key in data for key in
            ("title", "summary", "metrics", "items", "steps", "series", "fields", "rows", "progress", "header")):
        try:
            markup = _deterministic_semantic_markup(request)
            # A conventional key is not enough: its values must meet the existing
            # component read contract. This checks only; it does not project data.
            components = _compile_components(parse_widget_lpml(markup), request, None)
            def reads(value: Any) -> bool:
                if isinstance(value, dict):
                    return any(key == "path" and isinstance(child, str) and child.startswith("/data") or reads(child)
                               for key, child in value.items())
                return isinstance(value, list) and any(reads(child) for child in value)
            if not any(reads(component) for component in components):
                raise ValueError("The conventional keys do not supply a displayed value.")
        except (ValueError, KeyError, TypeError):
            pass
        else:
            if request.answer:
                root = ET.fromstring(markup)
                root.insert(0, ET.Element("ui-text", {"value": request.answer}))
                markup = ET.tostring(root, encoding="unicode")
            return markup
    def quoted(value: str) -> str:
        return escape(value, {'"': '&quot;'})
    def token(key: str) -> str:
        return key.replace('~', '~0').replace('/', '~1')
    scalars: list[tuple[str, Any]] = []
    lists: list[tuple[str, list[Any]]] = []
    def visit(value: Any, path: str) -> None:
        if isinstance(value, dict):
            for key, child in value.items():
                visit(child, path + '/' + token(key))
        elif isinstance(value, list):
            if path == '' and is_tool_array(value):
                for row in value:
                    name = row.get('tool')
                    source = '/' + token(str(name))
                    _, problem = canonical_pointer(data, source, strict_tools=True)
                    if problem:
                        raise ValueError(problem)
                    field = 'result' if 'result' in row else 'error'
                    if field in row:
                        visit(row[field], source + '/' + field)
            else:
                lists.append((path, value))
                displayable = (value and all(isinstance(row, dict) and isinstance(row.get('id'), str) and row['id'] for row in value)
                               and len({row['id'] for row in value}) == len(value)) and any(
                    all(isinstance(row.get(key), str) for row in value) for key in ('title', 'name', 'label'))
                if not displayable:
                    for index, row in enumerate(value):
                        visit(row, path + '/' + str(index))
        elif value is not None:
            scalars.append((path, value))
    visit(data, '')
    lines = [f'<ui-surface state="{request.state}">', '<ui-column gap="md">']
    if request.answer:
        lines.append(f'<ui-text value="{quoted(request.answer)}" />')
    item_actions = [action for action in request.allowed_actions
                    if any(binding.source == 'item' for binding in action.payload_bindings.values())]
    used_list = False
    for path, rows in lists:
        if used_list or not rows or not all(isinstance(row, dict) for row in rows):
            continue
        title = next((key for key in ('title', 'name', 'label')
                      if all(isinstance(row.get(key), str) for row in rows)), None)
        stable = all(isinstance(row.get('id'), str) and row['id'] for row in rows)
        if title is None or not stable or len({row['id'] for row in rows}) != len(rows):
            continue
        action = next((action for action in item_actions if all(
            resolve_json_pointer(row, binding.path) is not MISSING
            for row in rows for binding in action.payload_bindings.values()
            if binding.source == 'item')), None)
        meta = next((key for key in rows[0] if key not in (title, 'id')
                     and all(isinstance(row.get(key), (str, int, float, bool)) for row in rows)), title)
        stable = all(isinstance(row.get('id'), str) and row['id'] for row in rows)
        id_attr = ' id-path="id"' if stable else ''
        action_attr = f' action="{action.name}"' if action else ''
        lines.append('<ui-result-list source="{$' + quoted(path) + '}" title-path="'
                     + quoted(title) + '" meta-path="' + quoted(meta) + '"' + id_attr + action_attr + ' />')
        used_list = True
    # Prefer fields mentioned by the question, then the source's first usable leaves.
    selected = sorted(scalars, key=lambda item: 0 if item[0].rsplit('/', 1)[-1].lower()
                      in request.question.lower() else 1)[:3]
    for path, value in selected:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            name = path.rsplit('/', 1)[-1].replace('~1', '/').replace('~0', '~')
            label = quoted(name if name and '{$' not in name else 'Value')
            lines.append(f'<ui-stat label="{label}" value="{{$' + quoted(path) + '}" />')
        else:
            lines.append('<ui-text value="{$' + quoted(path) + '}" />')
    for action in request.allowed_actions:
        if action not in item_actions:
            lines.append(f'<ui-button label="{quoted(action.label)}" action="{action.name}" />')
    if len(lines) == 2:
        from littlepress_generation.lpml import AuthoringCompileError
        raise AuthoringCompileError("empty_surface", "/data", "The input data contains no readable values.")
    lines.extend(['</ui-column>', '</ui-surface>'])
    return '\n'.join(lines)


def _deterministic_authoring(
    request: WidgetSurfaceRequest,
) -> tuple[str, ProviderRunResult, str]:
    if request.answer and "{$" in request.answer:
        raise AuthoringCompileError("unsupported_literal", "/answer",
            "Offline authoring cannot represent the literal '{$' in answer with the current LPML text grammar.")
    markup = _deterministic_markup(request)
    # The same source and grammar limits apply before replay and final compilation.
    parse_widget_lpml(markup, WIDGET_COMPILE_LIMITS.authoring())
    run = ProviderRunResult(
        usage=UsageRecord(provider="deterministic", model="widget-recipes-v0"),
        warnings=[
            GuardrailWarning(
                code="deterministic_widget_fixture",
                message="Offline authoring built the Widget from its typed data shape.",
                severity="info",
            )
        ],
        raw_text=markup,
    )
    return markup, run, markup


def _parse_authoring(raw_text: str) -> str:
    return extract_widget_lpml(raw_text)


def compile_widget_surface(
    compile_request: WidgetCompileRequest,
    settings: InferenceSettings | None = None,
    *,
    allowed_icon_names: Collection[str] | None = None,
    limits: WidgetCompileLimits | None = None,
    surface_id: str | None = None,
    nodes_before: int = 0,
    project_data: bool = True,
) -> WidgetSurfaceOutput:
    """Compile and validate one authored surface.

    ``limits`` defaults to the Chat Widget's; a Flow Report body passes its own node,
    table-row, bar-row and budget limits. It is a keyword here rather than a request
    field, so no HTTP caller can raise a Widget's limits. ``surface_id`` and
    ``nodes_before`` are the Flow Report's too (see ``compile_widget``); a Widget leaves
    them out.
    """
    settings = settings or InferenceSettings()
    started = perf_counter()
    a2ui = compile_widget(
        compile_request.request,
        compile_request.widget_lpml,
        settings.workflow_version,
        allowed_icon_names,
        limits=limits,
        surface_id=surface_id,
        nodes_before=nodes_before,
        project_data=project_data,
        include_surface_artifact=True,
    )
    projection_plan = a2ui.pop("_projection_plan", {})
    surface_artifact = SurfaceArtifact.model_validate(a2ui.pop("_surface_artifact"))
    compile_ms = _elapsed_ms(started)
    validation_report = validate_a2ui(
        a2ui,
        budget=limits.budget() if limits else None,
        host_components=compile_request.request.host_components,
    )
    qa_report = qa_report_for_a2ui(a2ui)
    publish_policy = evaluate_publish_policy(validation_report, qa_report)
    _stamp_governance(
        a2ui,
        validation_report.status,
        [warning.message for warning in validation_report.warnings],
    )
    return WidgetSurfaceOutput(
        request=compile_request.request,
        widget_lpml=compile_request.widget_lpml,
        a2ui=a2ui,
        surface_artifact=surface_artifact,
        projection_plan=projection_plan,
        validation_report=validation_report,
        qa_report=qa_report,
        publish_policy=publish_policy,
        trace=RunTrace(
            workflow="compile_widget_surface",
            workflow_version=settings.workflow_version,
            usage=UsageRecord(provider="deterministic", model="widget-compiler-v0"),
            metadata={
                "authoring_profile": "widget_elemental",
                **_note_metadata(validation_report),
            },
        ),
        timings_ms={"compile": compile_ms, "total": compile_ms},
    )


def create_widget_surface(
    request: WidgetSurfaceRequest,
    settings: InferenceSettings | None = None,
    *,
    icon_match_request: IconMatchRequest | None = None,
    client: TextGenerationClient | None = None,
    cancellation: Cancellation | None = None,
    first_response: ProviderTextResult | None = None,
    diagnostic_emit: DiagnosticEmitter | None = None,
    first_diagnostic_started: bool = False,
) -> WidgetSurfaceOutput:
    """Author, compile, validate and (once) repair one Widget.

    ``first_response`` lets a streaming caller hand over the text it already received, so
    the model is not asked twice; repair still uses the provider client.

    Whatever fails after a model call completed -- the repair call (a timeout, an HTTP or
    transport error, a failed or truncated response) or an answer that still does not
    compile -- leaves carrying the run's billed usage (``billed_usage``): the calls that
    completed plus the failed one when the provider reported its usage. Cloud keeps one
    usage total per run and overwrites it, so it needs the whole run, not one call.
    """
    runs: list[ProviderRunResult] = []
    try:
        return _author_widget_surface(
            request,
            settings or InferenceSettings(),
            runs,
            icon_match_request=icon_match_request,
            client=client,
            cancellation=cancellation,
            first_response=first_response,
            diagnostic_emit=diagnostic_emit,
            first_diagnostic_started=first_diagnostic_started,
        )
    except Exception as error:
        if runs:
            carry_billed_usage(error, _run_usage(runs, billed_usage(error)))
        raise


def _author_widget_surface(
    request: WidgetSurfaceRequest,
    settings: InferenceSettings,
    runs: list[ProviderRunResult],
    *,
    icon_match_request: IconMatchRequest | None,
    client: TextGenerationClient | None,
    cancellation: Cancellation | None,
    first_response: ProviderTextResult | None,
    diagnostic_emit: DiagnosticEmitter | None,
    first_diagnostic_started: bool,
) -> WidgetSurfaceOutput:
    """``create_widget_surface``'s work; ``runs`` collects every model call that completed."""
    total_started = perf_counter()
    icon_match, icon_warnings = _safe_icon_match(
        icon_match_request or _icon_request_for_surface(request)
    )
    authoring_started = perf_counter()
    repair_count = 0
    repair_error: str | None = None
    initial_raw_text: str | None = None

    if settings.provider == "deterministic":
        widget_lpml, run, raw_text = _deterministic_authoring(request)
        runs.append(run)
        if diagnostic_emit is not None:
            diagnostic_emit(
                stage="widget.authoring",
                attempt=1,
                outcome="success",
                raw_text=raw_text,
                lpml=widget_lpml,
            )
    else:
        if diagnostic_emit is not None and not first_diagnostic_started:
            diagnostic_emit(stage="widget.authoring", attempt=1, outcome="started")
        if first_response is not None:
            # A stream that spent the whole ceiling before any text: a repair would hit the
            # same ceiling and bill a second call, so fail now, carrying the billed usage.
            truncated = truncated_before_any_text(first_response)
            if truncated is not None:
                raise truncated
        client_ = client or build_surface_authoring_client(settings)
        first = first_response or client_.generate_text(
            widget_developer_prompt(request),
            widget_user_prompt(request, icon_match),
        )
        runs.append(first.run)
        raw_text = first.text
        first_lpml: str | None = None
        try:
            widget_lpml = _parse_authoring(raw_text)
            first_lpml = widget_lpml
            compile_widget(
                request,
                widget_lpml,
                settings.workflow_version,
                icon_match.allowed_names,
            )
        except (ET.ParseError, ValidationError, ValueError) as first_error:
            if diagnostic_emit is not None:
                diagnostic_emit(
                    stage="widget.authoring",
                    attempt=1,
                    outcome="failed",
                    raw_text=raw_text,
                    lpml=first_lpml,
                    check_error=str(first_error),
                    error_code="validation_error",
                )
            repair_count = 1
            repair_error = str(first_error)
            initial_raw_text = raw_text
            if diagnostic_emit is not None:
                diagnostic_emit(stage="widget.authoring", attempt=2, outcome="started")
            try:
                if cancellation is not None and cancellation.cancelled:
                    raise RunCancelled("The run was cancelled before the repair model call.")
                repaired = client_.generate_text(
                    widget_developer_prompt(request),
                    widget_repair_prompt(request, icon_match, raw_text, str(first_error), first_lpml),
                )
            except RunCancelled:
                if diagnostic_emit is not None:
                    diagnostic_emit(
                        stage="widget.authoring",
                        attempt=2,
                        outcome="cancelled",
                        error_code="cancelled",
                    )
                raise
            runs.append(repaired.run)
            raw_text = repaired.text
            repaired_lpml: str | None = None
            try:
                widget_lpml = _parse_authoring(raw_text)
                repaired_lpml = widget_lpml
                compile_widget(
                    request,
                    widget_lpml,
                    settings.workflow_version,
                    icon_match.allowed_names,
                )
            except (ET.ParseError, ValidationError, ValueError) as repair_error:
                if diagnostic_emit is not None:
                    diagnostic_emit(
                        stage="widget.authoring",
                        attempt=2,
                        outcome="failed",
                        raw_text=raw_text,
                        lpml=repaired_lpml,
                        check_error=str(repair_error),
                        error_code="validation_error",
                    )
                if repaired.run.output_truncated:
                    # The repair stopped at the output ceiling: the provider's limit, not a
                    # bad answer (`output_limit_reached` for the partner).
                    raise ProviderOutputTruncated(
                        "The model hit its output token ceiling before finishing the repaired "
                        f"Widget: {repair_error}. {TRUNCATION_REMEDIATION}",
                        usage=_combine_usage(*runs),
                    ) from repair_error
                raise ValueError(
                    "Widget authoring failed deterministic compilation after one repair: "
                    f"{repair_error}"
                ) from repair_error
            if diagnostic_emit is not None:
                diagnostic_emit(
                    stage="widget.authoring",
                    attempt=2,
                    outcome="success",
                    raw_text=raw_text,
                    lpml=widget_lpml,
                )
        else:
            if diagnostic_emit is not None:
                diagnostic_emit(
                    stage="widget.authoring",
                    attempt=1,
                    outcome="success",
                    raw_text=raw_text,
                    lpml=widget_lpml,
                )

    authoring_ms = _elapsed_ms(authoring_started)
    compile_started = perf_counter()
    try:
        a2ui = compile_widget(
            request,
            widget_lpml,
            settings.workflow_version,
            icon_match.allowed_names,
            include_surface_artifact=True,
        )
    except Exception as error:
        if diagnostic_emit is not None:
            diagnostic_emit(
                stage="widget.compile",
                attempt=1 + repair_count,
                outcome="failed",
                raw_text=raw_text,
                lpml=widget_lpml,
                check_error=str(error),
                error_code="compile_error",
            )
        raise
    projection_plan = a2ui.pop("_projection_plan", {})
    surface_artifact = SurfaceArtifact.model_validate(a2ui.pop("_surface_artifact"))
    compile_ms = _elapsed_ms(compile_started)
    validation_report = validate_a2ui(a2ui, host_components=request.host_components)
    qa_report = qa_report_for_a2ui(a2ui)
    publish_policy = evaluate_publish_policy(validation_report, qa_report)
    _stamp_governance(
        a2ui,
        validation_report.status,
        [warning.message for warning in validation_report.warnings],
    )
    timings = {
        "icon_matching": round(icon_match.elapsed_ms),
        "authoring": authoring_ms,
        "compile": compile_ms,
        "total": _elapsed_ms(total_started),
    }
    if diagnostic_emit is not None:
        diagnostic_emit(
            stage="widget.result",
            attempt=1 + repair_count,
            outcome="success",
            raw_text=raw_text,
            lpml=widget_lpml,
            validation=validation_report.model_dump(mode="json"),
            qa=qa_report.model_dump(mode="json"),
            publish_policy=publish_policy.model_dump(mode="json"),
            timings_ms=dict(timings),
        )
    trace_metadata: dict[str, object] = {
        "authoring_profile": "widget_elemental",
        "runtime_protocol": "a2ui_v1_candidate",
        "footprint": request.footprint,
        "repair_count": repair_count,
        "provider_raw_widget": raw_text,
        "icons": _icon_trace(icon_match),
        **_note_metadata(validation_report),
    }
    if repair_error is not None:
        trace_metadata["repair_error"] = repair_error
    if initial_raw_text is not None:
        trace_metadata["provider_initial_raw_widget"] = initial_raw_text

    return WidgetSurfaceOutput(
        request=request,
        widget_lpml=widget_lpml,
        a2ui=a2ui,
        surface_artifact=surface_artifact,
        projection_plan=projection_plan,
        validation_report=validation_report,
        qa_report=qa_report,
        publish_policy=publish_policy,
        trace=RunTrace(
            workflow="widget_surface",
            workflow_version=settings.workflow_version,
            warnings=icon_warnings + [warning for run in runs for warning in run.warnings],
            usage=_combine_usage(*runs),
            metadata=trace_metadata,
        ),
        repair_count=repair_count,
        timings_ms=timings,
    )


__all__ = [
    "compile_widget_surface",
    "create_widget_surface",
]
