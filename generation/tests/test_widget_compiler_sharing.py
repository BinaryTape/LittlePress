"""Keep Lite and private Widget policies distinct around their shared compiler."""

from typing import Any

import pytest

from littlepress_generation.lpml import (
    AuthoringCompileError,
    WidgetLpmlFrontend,
    compile_widget_components,
)
from littlepress_foundation.catalog import base_catalog_manifest
from littlepress_foundation.contracts import GenerateRequest, HostActions
from lpml_test_helpers import compile_authoring_document
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.models import WidgetSurfaceRequest


def _request(data: dict[str, Any]) -> WidgetSurfaceRequest:
    return WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show the supplied result", data=data
    )


def _private(source: str, data: dict[str, Any]) -> list[dict[str, Any]]:
    bundle = compile_widget(_request(data), source, "test")
    return bundle["messages"][0]["createSurface"]["components"]  # type: ignore[no-any-return]


def _base(source: str, data: dict[str, Any]) -> list[dict[str, Any]]:
    return compile_widget_components(
        WidgetLpmlFrontend().parse(source),
        data=data,
        actions=HostActions(allowed=[], required=[]),
        icon_names=frozenset({"mail"}),
    )


def _surface(body: str) -> str:
    return f'<ui-surface recipe="result.summary">{body}</ui-surface>'


def test_shared_tree_keeps_ids_but_private_adapts_frame_and_inputs() -> None:
    source = _surface(
        '<ui-card><ui-input field-id="email" value="{$/email}" input="email" label="Email" /></ui-card>'
    )
    data = {"email": "reader@example.com"}
    base, private = _base(source, data), _private(source, data)
    assert base[0]["children"] == ["card_01"]
    assert private[0]["children"] == ["input_01"]
    assert base[-1]["value"] == {"path": "/data/email"}
    assert private[-1]["value"] == {"path": "/data/v0"}
    assert "leadingIcon" not in base[-1]
    assert private[-1]["leadingIcon"] == "mail"
    assert "fallback" not in base[-1]
    assert private[-1]["fallback"]["strategy"] == "replace_with_text"


@pytest.mark.parametrize(
    ("markup", "component", "extra"),
    [
        (
            '<ui-metric-group source="{$/items}" heading="Heading" caption="Caption" />',
            "MetricStrip_MetricRow",
            {"heading": "Heading", "caption": "Caption"},
        ),
        ('<ui-timeline source="{$/items}" />', "BenefitList_StepFlow", {}),
        (
            '<ui-chart source="{$/items}" kind="bar" title="Title" />',
            "InsightChart_BarChart",
            {"title": "Title", "labelField": "label", "seriesFields": ["value"]},
        ),
        (
            '<ui-chart source="{$/items}" kind="line" summary="Summary" />',
            "InsightChart_LineChart",
            {"summary": "Summary", "labelField": "label", "seriesFields": ["value"]},
        ),
        (
            '<ui-comparison rows="{$/items}" columns="{$/columns}" />',
            "ComparisonTable_Default",
            {"columns": {"path": "/data/v1"}},
        ),
    ],
)
def test_semantic_components_keep_private_properties(
    markup: str, component: str, extra: dict[str, Any]
) -> None:
    source = _surface(markup)
    # Every whole-data leaf needs real rows: since 2026-09-21 an empty block means the
    # private compiler does not draw the component at all.
    items: list[dict[str, Any]] = (
        [{"title": "One"}, {"title": "Two"}]
        if markup.startswith("<ui-timeline")
        else [
            {"label": "Inference", "value": 20269, "cells": [{"value": "20,269"}]},
            {"label": "Database", "value": 10135, "cells": [{"value": "10,135"}]},
        ]
    )
    data: dict[str, Any] = {"items": items, "columns": [{"label": "This month"}]}
    base, private = _base(source, data)[-1], _private(source, data)[-1]
    assert base["component"] == "lp.chart-elements"
    assert base["values"] == {"path": "/data/items"}
    assert private["items"] == {"path": "/data/v0"}
    assert private["component"] == component
    assert all(private[key] == value for key, value in extra.items())
    assert base["id"] == private["id"]


def test_widgets_reject_the_diverging_chart_that_lite_still_draws() -> None:
    source = _surface('<ui-chart source="{$/items}" kind="diverging" />')
    data: dict[str, Any] = {"items": []}
    assert _base(source, data)[-1]["component"] == "lp.chart-elements"
    with pytest.raises(ValueError, match=r'use one of kind="bar", "line"'):
        _private(source, data)


def test_legacy_scalars_do_not_change_lite_value_rules() -> None:
    source = _surface('<ui-stat value="12.50" label="Count" />')
    for compile_source in (_base, _private):
        with pytest.raises(AuthoringCompileError, match="must be bound"):
            compile_source(source, {})
    image = _surface('<ui-image source="/local.png" alt="Local image" />')
    for compile_source in (_base, _private):
        with pytest.raises(AuthoringCompileError):
            compile_source(image, {})


def test_result_templates_keep_order_and_relative_fields() -> None:
    data = {"items": [{"id": "first", "title": "First", "meta": "One"}]}
    source = _surface('<ui-result-list source="{$/items}" />')
    base, private = _base(source, data), _private(source, data)
    assert (
        [item["id"] for item in base]
        == [item["id"] for item in private]
        == [
            "root",
            "result_list_01_item",
            "result_list_01",
        ]
    )
    assert base[-1]["children"] == {"componentId": "result_list_01_item", "path": "/data/items"}
    assert private[-1]["children"] == {"componentId": "result_list_01_item", "path": "/data/v0"}


def test_private_budget_counts_the_extra_list_template() -> None:
    body = '<ui-result-list source="{$/items}" />' + '<ui-text value="Text" />' * 97
    items = [{"id": "first", "title": "First"}]
    assert len(_private(_surface(body), {"items": items})) == 100
    with pytest.raises(ValueError, match="101 components; the hard limit is 100"):
        _private(_surface(body + '<ui-text value="Extra" />'), {"items": items})


def test_low_level_mapping_does_not_apply_lite_normalization() -> None:
    source = _surface(
        '<ui-kicker value="Title" /><ui-kicker value="Two" /><ui-title value="Title" />'
    )
    assert len(_base(source, {})) == 4
    assert len(_private(source, {})) == 4
    request = GenerateRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "normalization-test",
            "question": "Show a result", "answer": "A result is available.",
            "data": {},
            "actions": {"allowed": [], "required": []},
            "locale": "en",
            "footprint": "medium",
            "state": "success",
            "chrome": {"frame": "card", "section_dividers": "none", "item_dividers": "none"},
            "render_target": {
                "protocol": "a2ui",
                "protocol_version": "1.0",
                "catalog": base_catalog_manifest().catalog.model_dump(),
                "capabilities": [],
            },
        }
    )
    normalized = compile_authoring_document(WidgetLpmlFrontend().parse(source), request)
    assert len(normalized.components) == 3


@pytest.mark.parametrize("caption", ["{$/missing}", "{$/items/01/title}", "Text {$/items}"])
def test_private_semantic_adapter_validates_properties_base_fallback_drops(caption: str) -> None:
    # A heading wins over caption in the base fallback. Atlas still displays both.
    source = _surface(
        f'<ui-metric-group source="{{$/items}}" heading="Heading" caption="{caption}" />'
    )
    data = {"items": [{"title": "First"}, {"title": "Second"}]}
    _base(source, data)
    with pytest.raises(ValueError):
        _private(source, data)


@pytest.mark.parametrize("tag", ["ui-metric-group", "ui-result-list"])
def test_padded_source_binding_cannot_bypass_icon_candidates(tag: str) -> None:
    request = _request({"items": [{"id": "one", "title": "First", "icon": "mail"}]})
    icon_field = ' icon-path=" icon "' if tag == "ui-result-list" else ""
    source = _surface(f'<{tag} source=" {{$/items}} "{icon_field} />')
    with pytest.raises(ValueError, match="outside this request's icon candidate set"):
        compile_widget(
            request, source, "test", allowed_icon_names=[]
        )


def test_timeline_passes_renamed_step_fields_to_step_flow() -> None:
    source = _surface('<ui-timeline source="{$/history}" title-path="event" detail-path="at" />')
    data = {"history": [{"event": "Opened", "at": "20:41"}, {"event": "Escalated", "at": "10:15"}]}
    step_flow = _private(source, data)[-1]
    assert step_flow["component"] == "BenefitList_StepFlow"
    assert (step_flow["titleField"], step_flow["detailField"]) == ("event", "at")
    assert "stateField" not in step_flow
