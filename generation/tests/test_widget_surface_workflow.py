from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr, ValidationError

from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget.compiler import (
    compile_widget,
    error_widget_messages,
    incremental_messages,
    loading_widget_bundle,
    parse_widget_lpml,
)
from littlepress_generation.widget.models import (
    WidgetActionCapability,
    WidgetActionPayloadBinding,
    WidgetCompileRequest,
    WidgetSurfaceRequest,
)
from littlepress_generation.report.prompts import report_developer_prompt
from littlepress_generation.widget.prompts import (
    ACTION_PLACEMENT_RULES,
    STATUS_TONE_RULES,
    widget_developer_prompt,
)
from widget_scenarios import list_widget_scenarios
from littlepress_generation.widget.workflow import (
    compile_widget_surface,
    create_widget_surface,
)


def _scenario_request(index: int = 0) -> WidgetSurfaceRequest:
    return list_widget_scenarios()[index].request


def _restaurant_action_request() -> WidgetSurfaceRequest:
    payload_properties = {
        key: {"type": "string"}
        for key in (
            "tool_call_id",
            "result_id",
            "restaurant_id",
            "availability_quote_id",
            "slot_id",
        )
    }
    return WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Let the user choose one available restaurant booking slot.",
        data={
            "tool_call_id": "call_restaurant_availability_01",
            "result_id": "availability_ember27_20260904",
            "restaurant": {"id": "rest_ember_27", "name": "Ember 27"},
            "availability_quote_id": "quote_ember27_20260904_dinner",
            "title": "Choose a dinner slot",
            "summary": "Ember 27 has three available slots; none is booked yet.",
            "items": [
                {"id": "slot_1830_counter", "title": "18:30", "meta": "Chef counter · 2 seats left"},
                {"id": "slot_1945_main", "title": "19:45", "meta": "Main dining room · Recommended"},
                {"id": "slot_2030_main", "title": "20:30", "meta": "Main dining room · Plenty of seats"},
            ],
        },

        allowed_actions=[
            WidgetActionCapability(
                name="reservation.slot.select",
                label="Choose slot",
                payload_schema={
                    "type": "object",
                    "properties": payload_properties,
                    "required": list(payload_properties),
                    "additionalProperties": False,
                },
                payload_bindings={
                    "tool_call_id": WidgetActionPayloadBinding(source="data", path="/tool_call_id"),
                    "result_id": WidgetActionPayloadBinding(source="data", path="/result_id"),
                    "restaurant_id": WidgetActionPayloadBinding(
                        source="data", path="/restaurant/id"
                    ),
                    "availability_quote_id": WidgetActionPayloadBinding(
                        source="data", path="/availability_quote_id"
                    ),
                    "slot_id": WidgetActionPayloadBinding(source="item", path="/id"),
                },
            )
        ],
        required_actions=["reservation.slot.select"],
        locale="zh-CN",
    )


def _component_names(result: Any) -> list[str]:
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    return [component["component"] for component in components]


def test_benchmark_suite_has_at_least_twenty_cross_domain_scenarios() -> None:
    scenarios = list_widget_scenarios()

    assert len(scenarios) >= 20
    assert len({scenario.id for scenario in scenarios}) == len(scenarios)
    assert {scenario.category for scenario in scenarios} >= {
        "summary",
        "timeline",
        "list",
        "metrics",
        "comparison",
        "chart",
        "host-handoff",
        "approval",
    }
    assert all(scenario.prompt != scenario.description for scenario in scenarios)


@pytest.mark.parametrize("scenario", list_widget_scenarios(), ids=lambda scenario: scenario.id)
def test_every_benchmark_fixture_compiles_and_passes_governance(scenario: Any) -> None:
    result = create_widget_surface(
        scenario.request,
        InferenceSettings.model_construct(),
    )

    assert result.validation_report.status == "pass"
    assert result.qa_report.status == "pass"
    assert result.publish_policy.status == "publishable"
    assert result.a2ui["authoring"]["profile"] == "elemental-authoring/a2ui-runtime"
    assert (
        result.a2ui["messages"][0]["createSurface"]["metadata"]["extensions"]["littlepress"][
            "flowModel"
        ]
        == "widget"
    )


def test_interactive_quote_scenario_replays_the_shared_calculation_fixture() -> None:
    scenario = next(
        item for item in list_widget_scenarios() if item.id == "interactive-quote"
    )
    expected = (
        Path(__file__).resolve().parent
        / "fixtures/lpml/model-output/interactive-quote.lpml"
    ).read_text(encoding="utf-8").strip()

    result = create_widget_surface(
        scenario.request, InferenceSettings.model_construct()
    )

    assert result.widget_lpml == expected
    hints = result.a2ui["messages"][0]["createSurface"]["metadata"]["extensions"][
        "littlepress"
    ]
    assert hints["requiredCapabilities"] == ["local-calculation-v1"]


def test_deterministic_quote_labels_follow_the_request_locale() -> None:
    """Only the fixed labels translate; business option labels stay in the Host data."""

    scenario = next(
        item for item in list_widget_scenarios() if item.id == "interactive-quote"
    )
    request = scenario.request
    assert request.locale.startswith("zh")

    chinese = create_widget_surface(
        request, InferenceSettings.model_construct()
    ).widget_lpml
    english = create_widget_surface(
        request.model_copy(update={"locale": "en"}),
        InferenceSettings.model_construct(),
    ).widget_lpml

    for label in ("报价", "单价", "数量", "折扣", "原价", "优惠", "总价"):
        assert label in chinese
        assert label not in english
    for label in ("Quote", "Unit price", "Quantity", "Discount", "Original amount", "You save", "Total"):
        assert label in english
    # Both variants keep the same calculation graph, and the discount choices stay bound
    # to the Host data instead of being translated here.
    assert "{@totalText}" in chinese and "{@totalText}" in english
    assert 'options="{$/discount_options}"' in chinese
    assert 'options="{$/discount_options}"' in english


def test_flight_fixture_carries_renderer_chrome_and_balanced_metric_metadata() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")
    result = create_widget_surface(scenario.request, InferenceSettings.model_construct())
    create = result.a2ui["messages"][0]["createSurface"]
    hints = create["metadata"]["extensions"]["littlepress"]

    assert hints["frame"] == "card"
    assert hints["sectionDividers"] == "subtle"
    assert hints["itemDividers"] == "inset"
    assert create["components"][0]["component"] == "LPStack_Default"
    assert all(component["component"] != "LPCard_Default" for component in create["components"])
    strip = next(component for component in create["components"] if component["component"] == "MetricStrip_MetricRow")
    from littlepress_generation.lpml import resolve_json_pointer
    metrics = resolve_json_pointer(create["dataModel"], strip["items"]["path"])
    assert metrics == [{key: value for key, value in row.items() if key != "id"}
                       for row in scenario.request.data["metrics"]]


def test_host_can_override_widget_frame_and_divider_policies() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")
    payload = scenario.request.model_dump(mode="json")
    payload["chrome"] = {
        "frame": "none",
        "section_dividers": "strong",
        "item_dividers": "none",
    }
    request = WidgetSurfaceRequest.model_validate(payload)
    result = create_widget_surface(request, InferenceSettings.model_construct())
    hints = result.a2ui["messages"][0]["createSurface"]["metadata"]["extensions"]["littlepress"]

    assert hints["frame"] == "none"
    assert hints["sectionDividers"] == "strong"
    assert hints["itemDividers"] == "none"


def test_retention_fixture_uses_renderer_owned_trend_geometry() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "retention-trend")
    result = create_widget_surface(scenario.request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    chart = next(component for component in components if component["id"].startswith("chart_"))

    # One number per row is the one-series case of the line chart, not a different
    # component. The rows still carry `emphasis`; the line chart marks the first and last
    # values instead of one highlighted point, and nothing reads it.
    assert chart["component"] == "InsightChart_LineChart"
    assert chart["seriesFields"] == ["value"]
    assert chart["summary"] == {"path": "/data/v3"}
    assert "path" not in chart


def test_spend_fixture_takes_the_one_series_case_of_the_series_bar() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "spend-breakdown")
    result = create_widget_surface(scenario.request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    chart = next(component for component in components if component["id"].startswith("chart_"))

    assert chart["component"] == "InsightChart_BarChart"
    assert chart["seriesFields"] == ["value"]
    assert "variant" not in chart


def _offline_chart(series: list[dict[str, Any]], **extra: Any) -> dict[str, Any]:
    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show how the supplied numbers moved",
        data={"title": "Channel mix", "summary": "Two channels", "series": series, **extra},

    )
    result = create_widget_surface(request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    assert result.validation_report.status == "pass"
    return next(component for component in components if component["id"].startswith("chart_"))


def test_offline_engine_reads_two_numbers_per_row_as_two_series() -> None:
    chart = _offline_chart(
        [
            {"label": "Paid search", "this_week": 4820, "last_week": 4110},
            {"label": "Organic", "this_week": 3960, "last_week": 3840},
        ],
        series_labels=["This week", "Last week"],
        chart_unit="sessions",
    )

    assert chart["component"] == "InsightChart_BarChart"
    assert chart["variant"] == "grouped"
    assert chart["labelField"] == "label"
    assert chart["seriesFields"] == ["this_week", "last_week"]
    assert chart["seriesLabels"] == ["This week", "Last week"]
    assert chart["unit"] == "sessions"


def test_offline_engine_keeps_time_like_labels_on_a_line_when_there_are_several_series() -> None:
    chart = _offline_chart(
        [
            {"label": "W33", "chat": 610, "email": 880},
            {"label": "W34", "chat": 690, "email": 820},
        ]
    )

    assert chart["component"] == "InsightChart_LineChart"
    assert chart["seriesFields"] == ["chat", "email"]
    # Without readable names the renderer falls back to the field names, never to colour.
    assert "seriesLabels" not in chart
    assert "variant" not in chart


def test_offline_engine_takes_the_first_four_numeric_fields_in_first_row_order() -> None:
    row = {"label": "W33", "e": 5, "d": 4, "c": 3, "b": 2, "a": 1}
    chart = _offline_chart([dict(row), {**row, "label": "W34"}])

    assert chart["seriesFields"] == ["e", "d", "c", "b"]


def test_offline_engine_ignores_a_field_one_row_is_missing_instead_of_padding_it() -> None:
    chart = _offline_chart(
        [
            {"label": "Search", "value": 10, "bounced": 2},
            {"label": "Social", "value": 8},
        ]
    )

    # Only `value` survives the intersection, so the bar draws one series.
    assert chart["component"] == "InsightChart_BarChart"
    assert chart["seriesFields"] == ["value"]


def test_offline_engine_drops_series_labels_it_cannot_split_apart() -> None:
    chart = _offline_chart(
        [
            {"label": "Search", "now": 10, "before": 8},
            {"label": "Social", "now": 8, "before": 9},
        ],
        series_labels=["This week, so far", "Last week"],
    )

    assert "seriesLabels" not in chart


def _offline_keyed_chart(key: str, rows: list[dict[str, Any]], **extra: Any) -> dict[str, Any]:
    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show the supplied numbers",
        data={"title": "Offline chart", "summary": "Offline", key: rows, **extra},

    )
    result = create_widget_surface(request, InferenceSettings.model_construct())
    assert result.validation_report.status == "pass"
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    return next(component for component in components if component["id"].startswith("chart_"))


def test_offline_engine_reads_shares_as_a_pie_with_one_named_field() -> None:
    chart = _offline_keyed_chart(
        "shares",
        [
            {"label": "Arrived damaged", "requests": 186},
            {"label": "Wrong size", "requests": 142},
            {"label": "Changed mind", "requests": 64},
        ],
        series_labels=["Requests"],
        chart_unit="requests",
    )

    assert chart["component"] == "InsightChart_PieChart"
    assert chart["variant"] == "pie"
    assert chart["seriesFields"] == ["requests"]
    assert chart["seriesLabels"] == ["Requests"]
    assert chart["unit"] == "requests"


@pytest.mark.parametrize(
    "rows",
    [
        # Seven slices is past the pie limit, so the rule must not fire at all.
        [{"label": f"Reason {index}", "requests": index + 1} for index in range(7)],
        # A negative share cannot be a slice, and neither can an all-zero set.
        [{"label": "Damaged", "requests": 5}, {"label": "Late", "requests": -2}],
        [{"label": "Damaged", "requests": 0}, {"label": "Late", "requests": 0}],
    ],
)
def test_offline_engine_leaves_shares_it_cannot_divide_undrawn(rows: list[dict[str, Any]]) -> None:
    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show the supplied numbers",
        data={"title": "Offline chart", "shares": rows},

    )
    result = create_widget_surface(request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]

    assert result.validation_report.status == "pass"
    assert not [item for item in components if item["id"].startswith("chart_")]


def test_offline_engine_stacks_time_ordered_non_negative_flows_into_an_area() -> None:
    chart = _offline_keyed_chart(
        "flows",
        [
            {"label": "09-14", "low": 26, "medium": 12, "high": 4},
            {"label": "09-15", "low": 28, "medium": 14, "high": 5},
            {"label": "09-16", "low": 31, "medium": 13, "high": 4},
        ],
        series_labels=["Low", "Medium", "High"],
    )

    assert chart["component"] == "InsightChart_AreaChart"
    assert chart["variant"] == "stacked"
    assert chart["seriesFields"] == ["low", "medium", "high"]


def test_offline_engine_draws_a_single_flow_as_one_overlaid_band() -> None:
    chart = _offline_keyed_chart(
        "flows",
        [{"label": f"09-1{index}", "open": 20 + index} for index in range(4)],
    )

    assert chart["component"] == "InsightChart_AreaChart"
    assert chart["variant"] == "overlay"
    assert chart["seriesFields"] == ["open"]


@pytest.mark.parametrize(
    "rows",
    [
        # Categories are not a run of time, so they are not volume over a period.
        [{"label": "Search", "open": 3}, {"label": "Social", "open": 4}, {"label": "Mail", "open": 5}],
        # An area is read from the baseline up, so a value below it has no shape.
        [{"label": "09-14", "open": 3}, {"label": "09-15", "open": -4}, {"label": "09-16", "open": 5}],
        # Two rows is below the area minimum.
        [{"label": "09-14", "open": 3}, {"label": "09-15", "open": 4}],
    ],
)
def test_offline_engine_leaves_flows_that_are_not_an_area_undrawn(rows: list[dict[str, Any]]) -> None:
    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show the supplied numbers",
        data={"title": "Offline chart", "flows": rows},

    )
    result = create_widget_surface(request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]

    assert result.validation_report.status == "pass"
    assert not [item for item in components if item["id"].startswith("chart_")]


def test_offline_engine_reads_points_as_a_scatter_with_x_y_and_a_weight() -> None:
    chart = _offline_keyed_chart(
        "points",
        [
            {"label": "Bulk export", "effort": 2, "impact": 8, "accounts": 14},
            {"label": "SSO", "effort": 5, "impact": 9, "accounts": 22},
            {"label": "Dark mode", "effort": 1, "impact": 4, "accounts": 9},
        ],
        series_labels=["Effort", "Impact", "Accounts asking"],
    )

    assert chart["component"] == "InsightChart_QuadrantMap"
    assert chart["seriesFields"] == ["effort", "impact", "accounts"]
    # A scatter is a cloud, not a quadrant: the tint stays opt-in.
    assert "variant" not in chart


def test_offline_engine_reads_scores_as_a_radar_only_while_they_stay_in_0_1() -> None:
    rows = [{"label": f"Axis {index}", "northwind": 0.5, "beacon": 0.6} for index in range(5)]
    chart = _offline_keyed_chart("scores", rows, series_labels=["Northwind", "Beacon"])

    assert chart["component"] == "InsightChart_RadarInsightChart"
    assert chart["seriesFields"] == ["northwind", "beacon"]

    out_of_range = [dict(row) for row in rows]
    out_of_range[0]["northwind"] = 3.5
    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show the supplied numbers",
        data={"title": "Offline chart", "scores": out_of_range},

    )
    result = create_widget_surface(request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]

    assert result.validation_report.status == "pass"
    assert not [item for item in components if item["id"].startswith("chart_")]


def test_offline_engine_reads_gauges_as_concentric_tracks() -> None:
    chart = _offline_keyed_chart(
        "gauges",
        [
            {"label": "API calls", "used": 812},
            {"label": "Storage", "used": 540},
            {"label": "Seats", "used": 233},
        ],
        series_labels=["Used"],
    )

    assert chart["component"] == "InsightChart_RadialBarChart"
    assert chart["seriesFields"] == ["used"]


@pytest.mark.parametrize(
    ("key", "rows"),
    [
        # Time-like labels promise an order a scatter does not draw.
        ("points", [{"label": "W33", "x": 1, "y": 2}, {"label": "W34", "x": 3, "y": 4}]),
        # One number per row is not a pair of coordinates.
        ("points", [{"label": "a", "x": 1}, {"label": "b", "x": 2}]),
        # Four axes is below the radar minimum.
        ("scores", [{"label": f"Axis {index}", "score": 0.5} for index in range(4)]),
        # Five tracks is past the radial maximum.
        ("gauges", [{"label": f"Q{index}", "used": index + 1} for index in range(5)]),
        # Nothing metered is nothing to compare.
        ("gauges", [{"label": "API", "used": 0}, {"label": "Storage", "used": 0}]),
    ],
)
def test_offline_engine_leaves_shapes_it_cannot_honour_undrawn(
    key: str, rows: list[dict[str, Any]]
) -> None:
    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show the supplied numbers",
        data={"title": "Offline chart", key: rows},

    )
    result = create_widget_surface(request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]

    assert result.validation_report.status == "pass"
    assert not [item for item in components if item["id"].startswith("chart_")]


def test_support_and_knowledge_presets_leave_presentation_and_interaction_open() -> None:
    scenarios = [
        scenario
        for scenario in list_widget_scenarios()
        if scenario.category in {"support", "knowledge"}
    ]

    assert len(scenarios) == 10
    # No presentation guidance: how to lay these out is left entirely to the model.
    assert all(scenario.request.instructions is None for scenario in scenarios)
    assert {len(scenario.request.allowed_actions) for scenario in scenarios} >= {0, 1, 2, 3}
    assert any(
        scenario.request.allowed_actions and not scenario.request.required_actions
        for scenario in scenarios
    )


def test_offline_authoring_places_every_standalone_action() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "support-multi-issue")
    result = create_widget_surface(scenario.request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    buttons = [
        component for component in components if component["component"] == "LPButton_Default"
    ]

    assert [button["tapAction"]["event"]["name"] for button in buttons] == [
        "billing.credit.apply",
        "billing.statement.open",
        "support.handoff",
    ]


def test_profile_fixture_uses_host_owned_inputs_and_typed_submit_bindings() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "profile-form-handoff")
    result = create_widget_surface(scenario.request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    fields = [
        component for component in components if component["component"] == "LPInputField_Default"
    ]
    button = next(
        component for component in components if component["component"] == "LPButton_Default"
    )

    assert [(field["fieldId"], field["valuePath"]) for field in fields] == [
        ("display_name", "/data/v3"),
        ("email", "/data/v7"),
        ("phone", "/data/v11"),
    ]
    assert [field["validation"] for field in fields] == [
        "none",
        "email",
        "phone-sg",
    ]
    assert button["tapAction"]["event"]["context"]["email"] == {"path": "/data/v7"}


def test_input_requires_a_bound_value_and_controlled_validation_profile() -> None:
    request = _scenario_request().model_copy(update={"required_actions": []})

    with pytest.raises(ValueError, match="value must use"):
        compile_widget(
            request,
            '<ui-surface recipe="input.form"><ui-input field-id="email" value="hello" label="Email" /></ui-surface>',
            "test",
        )

    with pytest.raises(ValueError, match="validation='remote-regex'"):
        compile_widget(
            request,
            '<ui-surface recipe="input.form"><ui-input field-id="email" value="{$/title}" label="Email" validation="remote-regex" /></ui-surface>',
            "test",
        )


def test_loading_and_error_states_keep_one_surface_identity() -> None:
    request = _scenario_request()
    loading = loading_widget_bundle(request, "test")
    create = loading["messages"][0]["createSurface"]
    state_component = next(
        component for component in create["components"] if component["id"] == "loading_state"
    )
    updates = error_widget_messages(request)

    assert state_component["component"] == "LPAsyncState_Default"
    assert state_component["state"] == "loading"
    assert updates[0]["updateComponents"]["surfaceId"] == create["surfaceId"]
    assert updates[0]["updateComponents"]["components"][0]["state"] == "error"
    assert updates[1]["updateDataModel"] == {
        "surfaceId": create["surfaceId"],
        "path": "/runtimeState/widgetState",
        "value": "error",
    }


def test_widget_parser_rejects_html_and_free_text_outside_text_tags() -> None:
    with pytest.raises(ValueError, match="Unsupported Widget LPML tag"):
        parse_widget_lpml("<ui-surface><div /></ui-surface>")

    with pytest.raises(ValueError, match="cannot carry free text"):
        parse_widget_lpml("<ui-surface><ui-column>hello</ui-column></ui-surface>")

    # Text inside a text tag reads as its value (decided 2026-10-09).
    text = parse_widget_lpml("<ui-surface><ui-text>hello</ui-text></ui-surface>").children[0]
    assert text.attributes == {"value": "hello"}


def test_widget_compiler_rejects_icons_outside_the_atlas_enum() -> None:
    request = _scenario_request().model_copy(update={"required_actions": []})

    with pytest.raises(ValueError, match="is not an Atlas icon name"):
        compile_widget(
            request,
            '<ui-surface><ui-icon name="invented-airline-logo" /></ui-surface>',
            "test",
        )


def test_widget_compiler_rejects_undeclared_action() -> None:
    request = _scenario_request().model_copy(update={"required_actions": []})

    with pytest.raises(ValueError, match="not declared in allowed_actions"):
        compile_widget(
            request,
            """
            <ui-surface recipe="result.summary">
              <ui-button label="Delete" action="account.delete" />
            </ui-surface>
            """,
            "test",
        )


def test_widget_compiler_rejects_a_required_action_missing_from_markup() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "revenue-snapshot")

    with pytest.raises(ValueError, match="omits required actions: revenue.open"):
        compile_widget(
            scenario.request,
            """
            <ui-surface recipe="result.metrics">
              <ui-card><ui-title value="{$/title}" /></ui-card>
            </ui-surface>
            """,
            "test",
        )


def test_widget_request_separates_allowed_and_required_actions() -> None:
    with pytest.raises(ValidationError, match="required_actions must be declared"):
        WidgetSurfaceRequest(answer="Compiler policy test.",
            question="Show an account summary",
            data={"title": "Account"},

            required_actions=["account.open"],
        )


def test_widget_compiler_rejects_a_binding_that_does_not_exist_in_typed_data() -> None:
    request = _scenario_request().model_copy(update={"required_actions": []})

    with pytest.raises(ValueError, match="does not exist in request.data"):
        compile_widget(
            request,
            """
            <ui-surface recipe="result.summary">
              <ui-title value="{$/json/headline}" />
            </ui-surface>
            """,
            "test",
        )


def test_widget_compiler_rejects_words_mixed_with_a_binding_where_no_text_is_shown() -> None:
    request = _scenario_request().model_copy(update={"required_actions": []})

    with pytest.raises(ValueError, match="must occupy the entire attribute value"):
        compile_widget(
            request,
            """
            <ui-surface recipe="result.summary">
              <ui-chip label="{$/title}" tone="tone {$/title}" />
            </ui-surface>
            """,
            "test",
        )


def test_repeated_action_payload_binds_stable_business_ids_without_model_literals() -> None:
    request = _restaurant_action_request()
    bundle = compile_widget(
        request,
        """
        <ui-surface recipe="result.list">
          <ui-result-list source="{$/items}" title-path="title" meta-path="meta"
            action="reservation.slot.select" />
        </ui-surface>
        """,
        "test",
    )
    components = bundle["messages"][0]["createSurface"]["components"]
    row = next(
        component for component in components if component["component"] == "LPListRow_Default"
    )
    context = row["tapAction"]["event"]["context"]

    assert context["tool_call_id"] == {"path": "/data/v0"}
    assert context["restaurant_id"] == {"path": "/data/v2"}
    assert context["slot_id"] == {"path": "id"}
    assert context["_littlepress"] == {
        "handler": "host",
        "risk": "low",
        "loadingBehavior": "component",
        "invokesModel": False,
    }


def test_repeated_action_payload_rejects_one_option_without_its_stable_id() -> None:
    request = _restaurant_action_request()
    data = request.model_dump(mode="json")["data"]
    del data["items"][1]["id"]
    request = request.model_copy(update={"data": data})

    with pytest.raises(ValueError, match="needs a stable non-empty 'id' field"):
        compile_widget(
            request,
            """
            <ui-surface recipe="result.list">
              <ui-result-list source="{$/items}" action="reservation.slot.select" />
            </ui-surface>
            """,
            "test",
        )


def test_item_bound_action_cannot_be_rendered_as_a_context_free_button() -> None:
    request = _restaurant_action_request()

    with pytest.raises(ValueError, match="cannot be rendered by a standalone button"):
        compile_widget(
            request,
            """
            <ui-surface recipe="result.list">
              <ui-button label="Continue" action="reservation.slot.select" />
            </ui-surface>
            """,
            "test",
        )


def test_numeric_progress_compiles_to_the_existing_atlas_progress_atom() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "export-progress")
    result = create_widget_surface(
        scenario.request,
        InferenceSettings.model_construct(),
    )
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    progress = next(
        component for component in components if component["component"] == "LPProgress_Default"
    )

    assert progress["value"] == {"path": "/data/v3"}
    assert progress["total"] == 100
    assert progress["label"] == {"path": "/data/v4"}


def _children(bundle: dict[str, Any], parent_id: str) -> list[str]:
    """The component names under one container, in the order the renderer draws them."""
    components = bundle["messages"][0]["createSurface"]["components"]
    names = {component["id"]: component["component"] for component in components}
    parent = next(component for component in components if component["id"] == parent_id)
    return [names[child] for child in parent["children"]]


def _buttons(bundle: dict[str, Any]) -> list[str]:
    components = bundle["messages"][0]["createSurface"]["components"]
    return [
        component["label"]
        for component in components
        if component["component"] == "LPButton_Default"
    ]


def test_high_risk_action_keeps_its_primary_intent_and_the_order_the_model_wrote() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "purchase-review")
    result = create_widget_surface(scenario.request, InferenceSettings.model_construct())
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    button = next(
        component for component in components if component["component"] == "LPButton_Default"
    )

    # Risk changes no colour: opening a host confirmation is not destructive.
    assert button["intent"] == "ink"

    # What comes before a high-risk action is the prompt's to recommend, not a compile
    # rule (decided 2026-10-08): a button above its disclosure still compiles,
    # and stays exactly where the model put it.
    bundle = compile_widget(
        scenario.request,
        """
        <ui-surface recipe="decision.confirmation">
          <ui-card><ui-column>
            <ui-title value="{$/title}" />
            <ui-button label="Continue" action="purchase.review_in_host" />
            <ui-caption value="{$/disclosure}" />
          </ui-column></ui-card>
        </ui-surface>
        """,
        "test",
    )
    assert _children(bundle, "column_01") == ["LPText_Default", "LPButton_Default", "LPText_Default"]


def test_standalone_action_stays_where_the_model_put_it() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")

    bundle = compile_widget(
        scenario.request,
        """
        <ui-surface recipe="result.summary">
          <ui-column>
            <ui-title value="{$/title}" />
            <ui-text value="{$/summary}" />
            <ui-button label="Open pass" action="flight.open_pass" />
            <ui-metric-group source="{$/metrics}" />
          </ui-column>
        </ui-surface>
        """,
        "test",
    )

    assert _children(bundle, "column_01") == [
        "LPText_Default",
        "LPText_Default",
        "LPButton_Default",
        "MetricStrip_MetricRow",
    ]
    assert "notes" not in bundle["authoring"]


def test_repeated_action_keeps_only_its_last_button() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")

    output = compile_widget_surface(
        WidgetCompileRequest(
            request=scenario.request,
            widget_lpml="""
            <ui-surface recipe="result.summary">
              <ui-column>
                <ui-row justify="between" align="start" wrap="true">
                  <ui-title value="{$/title}" />
                  <ui-button label="Open pass" action="flight.open_pass" intent="ghost" />
                </ui-row>
                <ui-metric-group source="{$/metrics}" />
                <ui-button label="Open boarding pass" action=" flight.open_pass "
                  intent="accent" />
              </ui-column>
            </ui-surface>
            """,
        ),
        InferenceSettings.model_construct(),
    )

    # The bottom one stays; the header row keeps its title and nothing else moves.
    assert _buttons(output.a2ui) == ["Open boarding pass"]
    assert _children(output.a2ui, "column_01") == [
        "LPStack_Default",
        "MetricStrip_MetricRow",
        "LPButton_Default",
    ]
    message = (
        'Removed <ui-button> 1 of 2 for action "flight.open_pass": a later button for the '
        "same action is on screen whenever this one is."
    )
    # A note, not a problem: the card passes and publishes, and the run trace keeps it.
    assert [
        (note.level, note.code, note.message) for note in output.validation_report.notes
    ] == [("info", "repeated_action_button_removed", message)]
    assert output.validation_report.status == "pass"
    assert output.publish_policy.status == "publishable"
    assert output.trace.metadata["removed_buttons"] == [message]


def test_a_row_left_empty_by_a_removed_button_goes_with_it() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")

    bundle = compile_widget(
        scenario.request,
        """
        <ui-surface recipe="result.summary">
          <ui-column>
            <ui-row justify="end"><ui-button label="Open pass" action="flight.open_pass" /></ui-row>
            <ui-title value="{$/title}" />
            <ui-row justify="end"><ui-button label="Open pass" action="flight.open_pass" /></ui-row>
          </ui-column>
        </ui-surface>
        """,
        "test",
    )

    assert _children(bundle, "column_01") == ["LPText_Default", "LPStack_Default"]
    assert _buttons(bundle) == ["Open pass"]


def test_list_rows_and_tab_panels_never_count_as_repeats() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")
    tabs = """
        <ui-tabs>
          <ui-tab label="Flight">
            <ui-title value="{$/title}" />
            <ui-button label="Open pass" action="flight.open_pass" />
          </ui-tab>
          <ui-tab label="Gate">
            <ui-result-list source="{$/metrics}" title-path="label" meta-path="value"
              action="flight.open_pass" />
            <ui-button label="Show pass" action="flight.open_pass" />
          </ui-tab>
        </ui-tabs>
    """

    # A list row's action belongs to its item, and a button in a tab panel is left alone.
    kept = compile_widget(
        scenario.request,
        f'<ui-surface recipe="result.summary"><ui-column>{tabs}</ui-column></ui-surface>',
        "test",
    )
    assert _buttons(kept) == ["Open pass", "Show pass"]
    assert "notes" not in kept["authoring"]

    # A button below the tabs does not take the panels' copies away either (2026-10-09).
    footer = compile_widget(
        scenario.request,
        f"""
        <ui-surface recipe="result.summary"><ui-column>
          {tabs}
          <ui-button label="Open boarding pass" action="flight.open_pass" />
        </ui-column></ui-surface>
        """,
        "test",
    )
    assert _buttons(footer) == ["Open pass", "Show pass", "Open boarding pass"]
    assert "notes" not in footer["authoring"]


def test_a_copy_in_one_tab_panel_never_takes_the_action_off_the_other_panels() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")

    bundle = compile_widget(
        scenario.request,
        """
        <ui-surface recipe="result.summary"><ui-column>
          <ui-row justify="between" align="start" wrap="true">
            <ui-title value="{$/title}" />
            <ui-button label="Open pass" action="flight.open_pass" />
          </ui-row>
          <ui-tabs>
            <ui-tab label="Flight">
              <ui-text value="{$/summary}" />
              <ui-button label="Show pass" action="flight.open_pass" />
            </ui-tab>
            <ui-tab label="Gate"><ui-metric-group source="{$/metrics}" /></ui-tab>
          </ui-tabs>
        </ui-column></ui-surface>
        """,
        "test",
    )

    # The panel's copy takes no part, and no copy outside follows the header one: both stay.
    assert _buttons(bundle) == ["Open pass", "Show pass"]
    assert "notes" not in bundle["authoring"]


def test_copies_outside_tabs_still_repeat_around_one_inside() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")

    bundle = compile_widget(
        scenario.request,
        """
        <ui-surface recipe="result.summary"><ui-column>
          <ui-row justify="between" align="start" wrap="true">
            <ui-title value="{$/title}" />
            <ui-button label="Open pass" action="flight.open_pass" />
          </ui-row>
          <ui-tabs>
            <ui-tab label="Flight">
              <ui-text value="{$/summary}" />
              <ui-button label="Show pass" action="flight.open_pass" />
            </ui-tab>
            <ui-tab label="Gate"><ui-metric-group source="{$/metrics}" /></ui-tab>
          </ui-tabs>
          <ui-button label="Open boarding pass" action="flight.open_pass" />
        </ui-column></ui-surface>
        """,
        "test",
    )

    # The panel's copy takes no part; the header copy repeats the footer one and goes.
    assert _buttons(bundle) == ["Show pass", "Open boarding pass"]
    assert [note["message"] for note in bundle["authoring"]["notes"]] == [
        'Removed <ui-button> 1 of 3 for action "flight.open_pass": a later button for the '
        "same action is on screen whenever this one is."
    ]


def test_a_button_in_a_form_or_a_tab_panel_is_never_removed() -> None:
    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Collect feedback",
        data={"title": "Feedback", "summary": "Two minutes, three questions."},

        allowed_actions=[
            WidgetActionCapability(name="feedback.send", label="Send"),
            WidgetActionCapability(name="feedback.cancel", label="Cancel"),
        ],
    )

    # Only copies outside every ui-tabs and ui-form are cleaned up: one inside keeps both.
    form = compile_widget(
        request,
        """
        <ui-surface><ui-column>
          <ui-title value="{$/title}" />
          <ui-form action="feedback.send" submit-label="Send">
            <ui-button label="Cancel" action="feedback.cancel" />
          </ui-form>
          <ui-button label="Cancel" action="feedback.cancel" />
        </ui-column></ui-surface>
        """,
        "test",
    )
    assert _buttons(form) == ["Cancel", "Cancel"]
    assert "notes" not in form["authoring"]

    # The same holds when the form or the panel has other content, and for two copies in
    # one panel.
    fuller = compile_widget(
        request,
        """
        <ui-surface><ui-column>
          <ui-title value="{$/title}" />
          <ui-form action="feedback.send" submit-label="Send">
            <ui-text value="{$/summary}" />
            <ui-button label="Cancel" action="feedback.cancel" />
          </ui-form>
          <ui-tabs>
            <ui-tab label="Leave">
              <ui-button label="Cancel" action="feedback.cancel" />
              <ui-text value="{$/summary}" />
              <ui-button label="Cancel" action="feedback.cancel" />
            </ui-tab>
          </ui-tabs>
          <ui-button label="Cancel" action="feedback.cancel" />
        </ui-column></ui-surface>
        """,
        "test",
    )
    assert _buttons(fuller) == ["Cancel"] * 4
    assert "notes" not in fuller["authoring"]

    # Deeper inside counts too: a button in a card in the form, or in a row in a panel.
    nested = compile_widget(
        request,
        """
        <ui-surface><ui-column>
          <ui-form action="feedback.send" submit-label="Send">
            <ui-card><ui-button label="Cancel" action="feedback.cancel" /></ui-card>
          </ui-form>
          <ui-tabs>
            <ui-tab label="Leave"><ui-row><ui-button label="Cancel" action="feedback.cancel" /></ui-row></ui-tab>
          </ui-tabs>
          <ui-button label="Cancel" action="feedback.cancel" />
        </ui-column></ui-surface>
        """,
        "test",
    )
    assert _buttons(nested) == ["Cancel"] * 3
    assert "notes" not in nested["authoring"]

    tabs = compile_widget(
        request,
        """
        <ui-surface><ui-column>
          <ui-tabs>
            <ui-tab label="About"><ui-text value="{$/summary}" /></ui-tab>
            <ui-tab label="Leave"><ui-button label="Cancel" action="feedback.cancel" /></ui-tab>
          </ui-tabs>
          <ui-button label="Cancel" action="feedback.cancel" />
        </ui-column></ui-surface>
        """,
        "test",
    )
    assert _buttons(tabs) == ["Cancel", "Cancel"]
    assert "notes" not in tabs["authoring"]


def test_a_copy_in_a_disabled_form_never_replaces_a_required_action_outside() -> None:
    # A review found: the panel rule removed the card's Cancel and kept only the copy in the
    # disabled form, so the reader had no usable Cancel although the Host requires one. A
    # form's buttons take no part in the cleanup, so both stay; a pending submit, which also
    # disables the form, is covered by the same rule.
    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Finish registration",
        data={"title": "Registration"},

        allowed_actions=[
            WidgetActionCapability(name="cancel", label="Cancel"),
            WidgetActionCapability(name="save", label="Save"),
        ],
        required_actions=["cancel"],
    )
    bundle = compile_widget(
        request,
        """
        <ui-surface><ui-column>
          <ui-card>
            <ui-title value="{$/title}" />
            <ui-button action="cancel" label="Cancel" />
          </ui-card>
          <ui-form disabled="true" action="save" submit-label="Save">
            <ui-text value="Waiting for verification" />
            <ui-button action="cancel" label="Cancel" />
          </ui-form>
        </ui-column></ui-surface>
        """,
        "test",
    )
    assert _buttons(bundle) == ["Cancel", "Cancel"]
    assert "notes" not in bundle["authoring"]


def test_single_low_risk_utility_action_can_use_the_first_header_row() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")
    result = compile_widget(
        scenario.request,
        """
        <ui-surface recipe="result.summary">
          <ui-column>
            <ui-row justify="between" align="start" wrap="true">
              <ui-column gap="xs">
                <ui-kicker value="{$/eyebrow}" />
                <ui-title value="{$/title}" />
              </ui-column>
              <ui-button label="Open pass" action="flight.open_pass" />
            </ui-row>
            <ui-text value="{$/summary}" />
            <ui-metric-group source="{$/metrics}" />
          </ui-column>
        </ui-surface>
        """,
        "test",
    )

    components = result["messages"][0]["createSurface"]["components"]
    header = next(component for component in components if component["id"].startswith("row_"))
    assert header["axis"] == "horizontal"
    assert header["align"] == "start"
    assert header["justify"] == "between"
    assert header["wrap"] is True


def test_footer_action_can_follow_an_optional_divider() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")
    result = compile_widget(
        scenario.request,
        """
        <ui-surface recipe="result.summary">
          <ui-column>
            <ui-title value="{$/title}" />
            <ui-text value="{$/summary}" />
            <ui-metric-group source="{$/metrics}" />
            <ui-divider />
            <ui-button label="Open pass" action="flight.open_pass" />
          </ui-column>
        </ui-surface>
        """,
        "test",
    )

    components = result["messages"][0]["createSurface"]["components"]
    column = next(component for component in components if component["id"].startswith("column_"))
    assert components[-1]["component"] == "LPButton_Default"
    assert column["children"][-1] == components[-1]["id"]


def test_widget_prompt_recommends_action_regions_without_claiming_a_check() -> None:
    prompt = widget_developer_prompt()

    assert "Header action" in prompt
    assert "Footer action" in prompt
    assert "after the summary and before repeated details" not in prompt
    # The header row holds only the title context: DeepSeek's most common slip on
    # 2026-10-08 was the summary written into that row.
    assert "holds only the kicker/title context and this action" in prompt
    # The compiler no longer checks placement or the danger colour, so the prompt
    # recommends them instead of stating them as rules.
    assert "must" not in ACTION_PLACEMENT_RULES
    assert "valid placements" not in prompt
    assert "on a high-risk capability" not in prompt


def test_only_the_widget_prompt_suggests_binding_a_status_tone() -> None:
    # A Widget's data can be refreshed after it is drawn and a Report's cannot, so only the
    # Widget prompt suggests binding a status colour, and as advice rather than a rule.
    assert STATUS_TONE_RULES in widget_developer_prompt()
    assert 'tone="{$/status_tone}"' in STATUS_TONE_RULES
    # An icon written next to a bound tone would stay a tick when the colour turns amber.
    assert "A chip whose tone\nis bound should have no icon" in STATUS_TONE_RULES
    assert "must" not in STATUS_TONE_RULES
    assert "status_tone" not in report_developer_prompt()


def test_the_offline_template_binds_a_status_tone_the_data_carries() -> None:
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")
    assert scenario.request.data["status_tone"] == "positive"
    result = create_widget_surface(scenario.request, InferenceSettings.model_construct())
    assert 'tone="{$/status_tone}"' in result.widget_lpml
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    [chip] = [component for component in components if component["component"] == "LPChip_Default"]
    # The renderer draws the status colour's default icon from the resolved tone.
    assert chip["tone"] == {"path": "/data/v3"}
    assert "leadingIcon" not in chip

    # Without a status colour in the data the template still writes one out.
    payload = scenario.request.model_dump(mode="json")
    del payload["data"]["status_tone"]
    result = create_widget_surface(_scenario_request(), InferenceSettings.model_construct())
    create = result.a2ui["messages"][0]["createSurface"]
    updates = incremental_messages(result.a2ui)

    assert updates[0]["updateComponents"]["surfaceId"] == create["surfaceId"]
    assert updates[1]["updateDataModel"]["surfaceId"] == create["surfaceId"]
    assert updates[1]["updateDataModel"]["path"] == "/"


def test_two_domains_with_one_data_shape_compile_to_the_same_structural_vocabulary() -> None:
    scenarios = {scenario.id: scenario for scenario in list_widget_scenarios()}
    first = create_widget_surface(
        scenarios["hotel-results"].request,
        InferenceSettings.model_construct(),
    )
    second = create_widget_surface(
        scenarios["task-queue"].request,
        InferenceSettings.model_construct(),
    )

    # The kicker follows the tool result's optional eyebrow, so it is not part of the shared structure.
    def without_kicker(output: Any) -> list[str]:
        return [name for name in _component_names(output) if name != "LPKicker_Default"]

    assert without_kicker(first) == without_kicker(second)


class _StubTextClient:
    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        assert "Elemental-style" in developer_prompt
        assert "allowed_actions" in user_prompt
        raw = (
            '<ui-surface recipe="result.summary"><ui-card><ui-column>'
            '<ui-title value="{$/title}" /><ui-text value="{$/summary}" />'
            '<ui-button label="Open pass" action="flight.open_pass" />'
            "</ui-column></ui-card></ui-surface>"
        )
        return ProviderTextResult(
            text=raw,
            run=ProviderRunResult(
                usage=UsageRecord(
                    provider="stub-remote", model="test", input_tokens=10, output_tokens=20
                ),
                raw_text=raw,
            ),
        )


def test_remote_authoring_still_uses_the_same_deterministic_compiler(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "littlepress_generation.widget.workflow.build_surface_authoring_client",
        lambda _settings: _StubTextClient(),
    )

    result = create_widget_surface(
        _scenario_request(),
        InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'),
    )

    assert result.validation_report.status == "pass"
    assert result.trace.usage.provider == "stub-remote"
    assert result.trace.metadata["authoring_profile"] == "widget_elemental"
    assert result.repair_count == 0


def _surface_hints(output: Any) -> dict[str, Any]:
    return dict(output.a2ui["messages"][0]["createSurface"]["metadata"]["extensions"]["littlepress"])


def test_the_widget_answer_is_only_lpml_and_the_surface_carries_no_density() -> None:
    # The prompt asks for one key; the plan and its fields are gone from the instructions.
    prompt = widget_developer_prompt()
    assert "Return only the Widget LPML: one `<ui-surface>` element" in prompt
    for removed in ("`plan`", "`widget_lpml`", "information_priority", "layout_intent", "comfortable"):
        assert removed not in prompt

    output = create_widget_surface(_scenario_request(), InferenceSettings.model_construct())

    assert "widget_plan" not in output.model_dump()
    assert "density" not in _surface_hints(output)
    # The offline engine answers the way a model does: the markup and nothing else.
    assert output.trace.metadata["provider_raw_widget"] == output.widget_lpml


def test_a_bare_pointer_meets_the_same_widget_limits_as_a_binding() -> None:
    # Luna wrote source="$/steps" in 3 of its 94 first answers on 2026-10-08. A pointer that
    # resolves is read as the binding it names before the Widget's own checks run, so it is
    # drawn like one and a chart bound this way still meets the Widget's 16-row limit.
    scenario = next(item for item in list_widget_scenarios() if item.id == "flight-status")
    bundle = compile_widget(
        scenario.request,
        '<ui-surface><ui-column><ui-title value="$/title" />'
        '<ui-metric-group source="$/metrics" />'
        '<ui-button label="Open pass" action="flight.open_pass" /></ui-column></ui-surface>',
        "test",
    )
    components = bundle["messages"][0]["createSurface"]["components"]
    title = next(c for c in components if c["component"] == "LPText_Default")
    metrics = next(c for c in components if c["component"] == "MetricStrip_MetricRow")
    assert title["text"] == {"path": "/data/v0"}
    assert metrics["items"] == {"path": "/data/v1"}

    request = WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show seventeen channels",
        data={"rows": [{"label": f"Channel {index}", "value": index} for index in range(17)]},

    )
    with pytest.raises(ValueError, match="has 17 rows; the limit is 16"):
        compile_widget(
            request, '<ui-surface><ui-chart kind="bar" source="$/rows" /></ui-surface>', "test"
        )
