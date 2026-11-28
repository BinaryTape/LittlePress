"""Route ui-chart to its Atlas component and fail loudly on everything in between.

Charts are the one Widget tag where the model names fields instead of writing values, so
the only thing standing between a mistyped field name and a wrong picture is the compiler.
Each check here has its own error text because the model repairs from that text.
"""

from __future__ import annotations

import json
from typing import Any

import pytest
from pydantic import SecretStr

from littlepress_generation.a2ui.messages import data_shape_errors
from littlepress_generation.surface.models import QaReport
from littlepress_generation.surface.policy import evaluate_publish_policy
from littlepress_generation.surface.validation import validate_a2ui
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget.compiler import (
    CHART_COMPONENTS,
    WIDGET_MAX_BAR_ROWS,
    compile_widget,
)
from littlepress_generation.widget.models import WidgetSurfaceRequest
from littlepress_generation.widget.streaming import compile_partial_widget
from littlepress_generation.widget.workflow import create_widget_surface
from littlepress_generation.lpml import WIDGET_LPML_FORMAT, WidgetLpmlFrontend
from littlepress_foundation.contracts import AuthoringDocument


TRAFFIC = [
    {"month": "2026-04", "web": 1820, "app": 910},
    {"month": "2026-05", "web": 2010, "app": 1180},
    {"month": "2026-06", "web": 1970, "app": 1440},
]
LEGACY_BARS = [
    {"id": "inference", "label": "Inference", "value": 20269},
    {"id": "database", "label": "Database", "value": 10135},
]


def _request(data: dict[str, Any]) -> WidgetSurfaceRequest:
    return WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show the supplied result",
        data=data,

    )


def _surface(chart: str) -> str:
    return f'<ui-surface><ui-column><ui-title value="Traffic" />{chart}</ui-column></ui-surface>'


def _components(chart: str, data: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    bundle = compile_widget(
        _request(data if data is not None else {"traffic": TRAFFIC}),
        _surface(chart),
        "test",
    )
    return bundle["messages"][0]["createSurface"]["components"]  # type: ignore[no-any-return]


def _chart(chart: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
    return _components(chart, data)[-1]


def _error(chart: str, data: dict[str, Any] | None = None) -> str:
    with pytest.raises(ValueError) as failure:
        _components(chart, data)
    return str(failure.value)


def _notes(chart: str, data: dict[str, Any] | None = None) -> list[str]:
    bundle = compile_widget(
        _request(data if data is not None else {"traffic": TRAFFIC}),
        _surface(chart),
        "test",
    )
    return [note["message"] for note in bundle["authoring"].get("notes", [])]


# --------------------------------------------------------------------- routing


@pytest.mark.parametrize(
    ("chart", "component"),
    [
        ('<ui-chart source="{$/rows}" kind="bar" />', "InsightChart_BarChart"),
        ('<ui-chart source="{$/rows}" kind="line" />', "InsightChart_LineChart"),
        (
            '<ui-chart source="{$/rows}" kind="bar" label-path="label" series-paths="value" />',
            "InsightChart_BarChart",
        ),
        (
            '<ui-chart source="{$/rows}" kind="line" label-path="label" series-paths="value" />',
            "InsightChart_LineChart",
        ),
    ],
)
def test_a_bar_or_line_routes_to_its_series_component_with_or_without_field_names(
    chart: str, component: str
) -> None:
    # Single-series data is the one-series case of the same component, not a second one.
    assert _chart(chart, {"rows": LEGACY_BARS})["component"] == component


@pytest.mark.parametrize(
    ("kind", "component"),
    [
        ("area", "InsightChart_AreaChart"),
        ("pie", "InsightChart_PieChart"),
        ("donut", "InsightChart_PieChart"),
        ("radial", "InsightChart_RadialBarChart"),
    ],
)
def test_a_kind_added_after_the_mapping_attributes_routes_with_or_without_them(
    kind: str, component: str
) -> None:
    rows = {"rows": [{"label": f"Row {index}", "value": index + 1} for index in range(4)]}
    named = _chart(
        f'<ui-chart source="{{$/rows}}" kind="{kind}" label-path="label" series-paths="value" />',
        rows,
    )
    bare = _chart(f'<ui-chart source="{{$/rows}}" kind="{kind}" />', rows)

    assert named["component"] == component
    # No single-series component exists to fall back to, so the fields are always
    # written out and the renderer still never infers which column is the value.
    assert bare["component"] == component
    assert bare["labelField"] == "label"
    assert bare["seriesFields"] == ["value"]


def test_the_kind_is_what_decides_whether_the_ring_has_a_hole() -> None:
    rows = {"rows": [{"label": "a", "value": 2}, {"label": "b", "value": 3}]}

    assert _chart('<ui-chart source="{$/rows}" kind="pie" />', rows)["variant"] == "pie"
    assert _chart('<ui-chart source="{$/rows}" kind="donut" />', rows)["variant"] == "donut"


def test_an_area_carries_the_variant_the_author_wrote() -> None:
    rows = {"rows": [{"label": f"0{index}-01", "a": index, "b": index} for index in range(1, 5)]}
    chart = _chart(
        '<ui-chart source="{$/rows}" kind="area" variant="stacked" label-path="label" '
        'series-paths="a,b" unit="tickets" />',
        rows,
    )

    assert chart["component"] == "InsightChart_AreaChart"
    assert chart["variant"] == "stacked"
    assert chart["seriesFields"] == ["a", "b"]
    assert "orientation" not in chart


def test_a_radar_and_a_scatter_reuse_the_components_the_catalog_already_had() -> None:
    scores = {"rows": [{"label": f"Axis {index}", "value": 0.5} for index in range(5)]}
    radar = _chart('<ui-chart source="{$/rows}" kind="radar" />', scores)
    points = {"rows": [{"label": "a", "x": 1, "y": 2}, {"label": "b", "x": 3, "y": 4}]}
    scatter = _chart(
        '<ui-chart source="{$/rows}" kind="scatter" series-paths="x,y" />', points
    )

    assert radar["component"] == "InsightChart_RadarInsightChart"
    assert radar["labelField"] == "label"
    assert radar["seriesFields"] == ["value"]
    # The compiler never writes the axes + values props the contract dropped on 2026-09-24.
    assert "axes" not in radar and "values" not in radar
    assert scatter["component"] == "InsightChart_QuadrantMap"
    assert scatter["seriesFields"] == ["x", "y"]
    # The quadrant tint is opt-in; a scatter written without it stays a bare plot.
    assert "variant" not in scatter
    assert _chart(
        '<ui-chart source="{$/rows}" kind="scatter" variant="quadrant" series-paths="x,y" />',
        points,
    )["variant"] == "quadrant"


def test_a_scatter_takes_no_unit_because_its_axes_measure_different_things() -> None:
    """One unit cannot name two axes, and the renderer used to glue it onto both.

    The 2026-09-20 acceptance run produced "Effort (story points, weighted score,
    accounts)" on the x axis and the same string down the y axis. The unit is dropped
    the way variant and orientation are, so the card still shows every bound value.
    """

    points = {"rows": [{"label": "a", "x": 1, "y": 2}, {"label": "b", "x": 3, "y": 4}]}
    markup = (
        '<ui-chart source="{$/rows}" kind="scatter" series-paths="x,y" '
        'unit="story points, weighted score, accounts" />'
    )

    assert "unit" not in _chart(markup, points)
    assert _notes(markup, points) == [
        '<ui-chart> kind="scatter" has one axis per field, and they do not share a unit, '
        'so unit="story points, weighted score, accounts" was dropped; '
        "series-labels name the axes."
    ]
    # Every other kind still carries the unit it was given.
    bar = '<ui-chart source="{$/traffic}" label-path="month" kind="bar" series-paths="web,app" unit="sessions" />'
    assert _chart(bar)["unit"] == "sessions"
    assert _notes(bar) == []


def test_every_route_in_the_table_is_reachable_from_markup() -> None:
    assert set(CHART_COMPONENTS) == {
        "bar",
        "line",
        "area",
        "pie",
        "donut",
        "radar",
        "radial",
        "scatter",
    }


def test_a_bar_without_field_names_reads_label_and_value() -> None:
    chart = _chart(
        '<ui-chart source="{$/rows}" kind="bar" title="Spend" caption="USD" />',
        {"rows": LEGACY_BARS},
    )

    assert chart["component"] == "InsightChart_BarChart"
    assert chart["labelField"] == "label"
    assert chart["seriesFields"] == ["value"]
    assert "seriesLabels" not in chart
    assert chart["items"] == {"path": "/data/v0"}


def test_a_mapped_chart_writes_both_field_names_so_the_renderer_never_infers_them() -> None:
    chart = _chart(
        '<ui-chart source="{$/traffic}" kind="bar" variant="stacked" orientation="horizontal" '
        'label-path="month" series-paths="web,app" series-labels="Web,App" unit="visits" '
        'title="{$/title}" summary="Two channels" caption="Monthly" />',
        {"traffic": TRAFFIC, "title": "Monthly traffic"},
    )

    assert chart["component"] == "InsightChart_BarChart"
    # The data stays a binding: the Host can still update it without a new surface.
    assert chart["items"] == {"path": "/data/v0"}
    assert chart["labelField"] == "month"
    assert chart["seriesFields"] == ["web", "app"]
    assert chart["seriesLabels"] == ["Web", "App"]
    assert chart["variant"] == "stacked"
    assert chart["orientation"] == "horizontal"
    assert chart["unit"] == "visits"
    assert chart["title"] == {"path": "/data/v1"}
    assert chart["summary"] == "Two channels"
    assert json.dumps(chart).count("1820") == 0


def test_a_mapped_chart_without_named_series_still_declares_the_default_field() -> None:
    chart = _chart(
        '<ui-chart source="{$/rows}" kind="line" label-path="label" />', {"rows": LEGACY_BARS}
    )

    assert chart["labelField"] == "label"
    assert chart["seriesFields"] == ["value"]
    assert "seriesLabels" not in chart
    assert "variant" not in chart


def test_a_mapped_line_never_carries_bar_only_layout_properties() -> None:
    chart = _chart(
        '<ui-chart source="{$/traffic}" kind="line" label-path="month" series-paths="web,app" />'
    )

    assert chart["component"] == "InsightChart_LineChart"
    assert "variant" not in chart and "orientation" not in chart


# ---------------------------------------------------------------- error texts


def test_a_kind_atlas_cannot_draw_yet_names_the_kinds_that_work() -> None:
    message = _error('<ui-chart source="{$/traffic}" kind="sankey" series-paths="web" />')

    assert 'kind="sankey" is not available in Widgets' in message
    assert (
        'use one of kind="bar", "line", "area", "pie", "donut", "radar", "radial", "scatter"'
        in message
    )
    assert "label-path and series-paths" in message


def test_diverging_is_still_refused_after_the_mapping_attributes_arrived() -> None:
    message = _error('<ui-chart source="{$/traffic}" kind="diverging" label-path="month" />')

    assert 'kind="diverging" is not available in Widgets' in message


def test_too_many_rows_for_the_routed_component_names_the_limit() -> None:
    rows = [{"label": f"Week {index}", "a": index, "b": index} for index in range(17)]
    message = _error(
        '<ui-chart source="{$/rows}" kind="bar" label-path="label" series-paths="a,b" />',
        {"rows": rows},
    )

    assert message == (
        '<ui-chart> kind="bar" has 17 rows; the limit is 16. '
        "Group the tail into one row or split into two charts."
    )


def test_one_row_is_enough_for_a_bar() -> None:
    # A single bar still makes a chart: the one bar chart takes a one-row series.
    chart = _chart('<ui-chart source="{$/rows}" kind="bar" />', {"rows": LEGACY_BARS[:1]})

    assert chart["component"] == "InsightChart_BarChart"


def test_too_few_rows_for_a_line_says_how_many_it_needs() -> None:
    message = _error(
        '<ui-chart source="{$/rows}" kind="line" label-path="label" series-paths="value" />',
        {"rows": LEGACY_BARS[:1]},
    )

    assert message == (
        '<ui-chart> kind="line" has 1 rows; it needs at least 2. '
        "Use a metric group for a single value."
    )


def test_an_empty_chart_is_not_drawn_and_costs_the_card_nothing() -> None:
    """A feed that carried no rows today is not a defect (decided 2026-09-21).

    Until then the empty array reached the catalog data shape and failed the whole
    card with catalog_shape_error, whatever the comment in the compiler claimed.
    """

    components = _components('<ui-chart source="{$/rows}" kind="line" />', {"rows": []})

    # The heading the author wrote stays: guessing which text belonged to the chart is
    # not the compiler's call. Only the chart is gone.
    assert [component["component"] for component in components] == [
        "LPStack_Default",
        "LPStack_Default",
        "LPText_Default",
    ]


def test_a_negative_value_cannot_hide_inside_a_stacked_bar() -> None:
    rows = [
        {"label": "Apr", "web": 1820, "app": 910},
        {"label": "May", "web": 2010, "app": -12},
    ]
    message = _error(
        '<ui-chart source="{$/rows}" kind="bar" variant="stacked" series-paths="web,app" />',
        {"rows": rows},
    )

    assert message == (
        '<ui-chart> variant="stacked": row 2 has a negative "app". '
        'Stacked bars need values >= 0; use variant="grouped" for gains and losses.'
    )


def test_a_grouped_bar_may_still_carry_gains_and_losses() -> None:
    rows = [
        {"label": "Apr", "web": 1820, "app": 910},
        {"label": "May", "web": 2010, "app": -12},
    ]
    chart = _chart(
        '<ui-chart source="{$/rows}" kind="bar" variant="grouped" series-paths="web,app" />',
        {"rows": rows},
    )

    assert chart["variant"] == "grouped"


@pytest.mark.parametrize(
    ("chart", "dropped"),
    [
        (
            '<ui-chart source="{$/traffic}" label-path="month" kind="line" variant="stacked" series-paths="web,app" />',
            '<ui-chart> kind="line" cannot draw variant="stacked", so it was dropped; '
            "the chart still shows every bound value.",
        ),
        (
            '<ui-chart source="{$/traffic}" label-path="month" kind="bar" variant="overlay" series-paths="web,app" />',
            '<ui-chart> kind="bar" cannot draw variant="overlay", so it was dropped; '
            "the chart still shows every bound value.",
        ),
        (
            '<ui-chart source="{$/traffic}" label-path="month" kind="line" orientation="horizontal" '
            'series-paths="web,app" />',
            '<ui-chart> kind="line" cannot draw orientation="horizontal", so it was dropped; '
            "the chart still shows every bound value.",
        ),
    ],
)
def test_a_look_the_routed_component_cannot_draw_is_dropped_with_a_note(
    chart: str, dropped: str
) -> None:
    # variant and orientation only choose a look. Failing the whole Widget over one threw
    # away every value the card carried; the report keeps the loss visible instead.
    assert _notes(chart) == [dropped]
    assert "variant" not in _chart(chart) or _chart(chart).get("variant") != "stacked"
    assert "orientation" not in _chart(chart)


def test_a_dropped_look_is_informational_and_moves_no_gate() -> None:
    """A by-design drop must not cost a Widget its publish state.

    9 of 27 runs in the 2026-09-20 acceptance ended needs_human_review purely because
    a presentation attribute had been dropped, which is exactly what the drop was
    introduced to avoid.
    """

    bundle = compile_widget(
        _request({"traffic": TRAFFIC}),
        _surface(
            '<ui-chart source="{$/traffic}" label-path="month" kind="line" variant="overlay" '
            'orientation="vertical" series-paths="web,app" />'
        ),
        "test",
    )
    report = validate_a2ui(bundle)

    assert report.status == "pass"
    assert report.warnings == []
    assert [(issue.level, issue.code) for issue in report.notes] == [
        ("info", "authoring_property_dropped"),
        ("info", "authoring_property_dropped"),
    ]
    policy = evaluate_publish_policy(report, QaReport(status="pass"))
    assert policy.status == "publishable"


def test_an_enum_value_no_chart_has_is_still_an_error() -> None:
    message = _error(
        '<ui-chart source="{$/traffic}" label-path="month" kind="bar" variant="donut" series-paths="web,app" />'
    )

    assert message == "<ui-chart> variant='donut' is unsupported."


def test_a_slice_limit_is_counted_in_slices_and_spells_out_the_remedy() -> None:
    """The one limit the report standard keeps, so the message has to say what to do.

    "Use a bar instead" leaves the author with the same nine rows. The report standard's own
    practice is the remedy, so the message carries it in words.
    """

    rows = [{"label": f"Reason {index}", "value": index + 1} for index in range(9)]
    message = _error('<ui-chart source="{$/rows}" kind="pie" />', {"rows": rows})

    assert message == (
        '<ui-chart> kind="pie" has 9 slices; the limit is 6. '
        'Keep the top 5 and group the rest into one "Other" slice, then put the full '
        "list in a ui-result-list; more than 6 slices cannot be read at any width."
    )


def test_a_pie_refuses_a_negative_slice_and_offers_the_chart_that_takes_one() -> None:
    rows = [{"label": "Refunds", "value": 12}, {"label": "Chargebacks", "value": -12}]
    message = _error('<ui-chart source="{$/rows}" kind="donut" />', {"rows": rows})

    assert message == (
        '<ui-chart> kind="donut": row 2 has a negative "value". '
        'Pie slices need values >= 0; use kind="bar" for gains and losses.'
    )


def test_a_pie_of_nothing_but_zeros_says_there_is_nothing_to_divide() -> None:
    rows = [{"label": "Damaged", "value": 0}, {"label": "Late", "value": 0}]
    message = _error('<ui-chart source="{$/rows}" kind="pie" />', {"rows": rows})

    assert message == (
        '<ui-chart> kind="pie": every slice is 0, so there is nothing to divide. '
        "Bind a field that carries the counts, or use a metric group."
    )


def test_an_area_is_read_from_the_baseline_up_so_it_refuses_a_negative_value() -> None:
    rows = [
        {"label": "09-14", "open": 26},
        {"label": "09-15", "open": 28},
        {"label": "09-16", "open": -4},
    ]
    message = _error(
        '<ui-chart source="{$/rows}" kind="area" label-path="label" series-paths="open" />',
        {"rows": rows},
    )

    assert message == (
        '<ui-chart> kind="area": row 3 has a negative "open". '
        'Areas need values >= 0; use kind="line" for gains and losses.'
    )


def test_a_look_that_belongs_to_another_kind_never_reaches_the_component() -> None:
    rows = {"rows": [{"label": f"0{index}-01", "a": index} for index in range(1, 5)]}

    assert "variant" not in _chart(
        '<ui-chart source="{$/rows}" kind="area" variant="grouped" series-paths="a" />', rows
    )
    assert "orientation" not in _chart(
        '<ui-chart source="{$/rows}" kind="area" orientation="horizontal" series-paths="a" />',
        rows,
    )


def test_a_radar_axis_is_a_normalised_score_not_a_raw_count() -> None:
    rows = [{"label": f"Axis {index}", "score": 0.5} for index in range(5)]
    rows[0]["score"] = 3.5
    message = _error(
        '<ui-chart source="{$/rows}" kind="radar" series-paths="score" />', {"rows": rows}
    )

    assert message == (
        '<ui-chart> kind="radar": row 1 has a "score" outside 0-1. '
        'Radar values are normalised scores; bind a 0-1 field or use kind="bar".'
    )


def test_a_radar_with_too_few_axes_is_told_what_a_radar_draws() -> None:
    rows = [{"label": f"Axis {index}", "score": 0.5} for index in range(4)]
    message = _error(
        '<ui-chart source="{$/rows}" kind="radar" series-paths="score" />', {"rows": rows}
    )

    assert message == (
        '<ui-chart> kind="radar" has 4 axes; it needs at least 5. '
        'Radar draws 5 or 6 axes; use kind="bar" for fewer.'
    )


def test_a_radial_track_cannot_run_backwards() -> None:
    rows = [{"label": "API", "used": 812}, {"label": "Storage", "used": -4}]
    message = _error(
        '<ui-chart source="{$/rows}" kind="radial" series-paths="used" />', {"rows": rows}
    )

    assert message == (
        '<ui-chart> kind="radial": row 2 has a negative "used". '
        'Radial tracks need values >= 0; use kind="bar" for gains and losses.'
    )


def test_too_many_points_for_a_scatter_are_counted_in_points() -> None:
    rows = [{"label": f"P{index}", "x": index, "y": index} for index in range(25)]
    message = _error(
        '<ui-chart source="{$/rows}" kind="scatter" series-paths="x,y" />', {"rows": rows}
    )

    assert message.startswith('<ui-chart> kind="scatter" has 25 points; the limit is 24.')


def test_a_scatter_needs_both_coordinates_before_it_can_be_drawn() -> None:
    rows = {"rows": [{"label": "a", "x": 1}, {"label": "b", "x": 2}]}
    message = _error('<ui-chart source="{$/rows}" kind="scatter" series-paths="x" />', rows)

    # The shared compiler owns this one; the message still has to reach the model.
    assert 'kind="scatter" needs series-paths with x and y' in message
    assert "bubble size" in message


def test_the_shared_compiler_still_owns_the_field_level_errors() -> None:
    message = _error('<ui-chart source="{$/traffic}" kind="bar" series-paths="wep,app" />')

    assert 'no row has a field named "wep"' in message
    assert "Available numeric fields: web, app." in message


def test_series_labels_stay_a_binding_so_the_host_can_relabel_a_series() -> None:
    chart = _chart(
        '<ui-chart source="{$/traffic}" kind="bar" label-path="month" series-paths="web,app" '
        'series-labels="{$/names}" />',
        {"traffic": TRAFFIC, "names": ["Web", "App"]},
    )

    # seriesLabels is a DynamicValue in every chart contract and all three renderers
    # resolve it, so flattening it here would only cost the Host an updateDataModel.
    assert chart["seriesLabels"] == {"path": "/data/v1"}
    assert data_shape_errors(
        compile_widget(
            _request({"traffic": TRAFFIC, "names": ["Web", "App"]}),
            _surface(
                '<ui-chart source="{$/traffic}" kind="bar" label-path="month" '
                'series-paths="web,app" series-labels="{$/names}" />'
            ),
            "test",
        )["messages"]
    ) == []


def test_a_bound_series_labels_list_of_the_wrong_length_is_repairable() -> None:
    message = _error(
        '<ui-chart source="{$/traffic}" kind="bar" label-path="month" series-paths="web,app" '
        'series-labels="{$/names}" />',
        {"traffic": TRAFFIC, "names": ["Web"]},
    )

    assert message == (
        "<ui-chart> series-labels has 1 entries for 2 series-paths; "
        "they must match one for one."
    )


def test_every_problem_a_chart_has_arrives_in_one_repairable_message() -> None:
    # The shape 9 of 18 acceptance runs hit: a JSON array of field names and a bound
    # label list. Reporting only the first spends the single repair round on it.
    message = _error(
        '<ui-chart source="{$/traffic}" kind="line" label-path="month" '
        'series-paths="[&quot;chat&quot;,&quot;email&quot;]" series-labels="{$/series_labels}" />',
        {"traffic": TRAFFIC},
    )

    assert message == (
        "<ui-chart> has 2 problems; fix all of them in one replacement:\n"
        "1. <ui-chart> series-paths must be a comma-separated list of item field names, "
        'with no quotes, brackets or bindings: write series-paths="web,app".\n'
        "2. Binding '/series_labels' does not exist in request.data."
    )


def test_a_foundation_problem_and_a_business_problem_arrive_together() -> None:
    rows = [{"label": f"Reason {index}", "value": index + 1, "share": index} for index in range(9)]
    rows[0]["value"] = "many"
    message = _error(
        '<ui-chart source="{$/rows}" kind="pie" series-paths="value" />', {"rows": rows}
    )

    assert message.startswith("<ui-chart> has 2 problems; fix all of them in one replacement:")
    assert 'row 1 has no numeric "value"' in message
    assert '2. <ui-chart> kind="pie" has 9 slices; the limit is 6.' in message


# ------------------------------------------------------- catalog data shapes


def test_data_shape_errors_catch_rows_beyond_the_catalog_limit() -> None:
    bundle = compile_widget(
        _request({"rows": [{"label": f"Row {index}", "value": index} for index in range(4)]}),
        _surface('<ui-chart source="{$/rows}" kind="bar" label-path="label" series-paths="value" />'),
        "test",
    )
    # Reach past the compiler the way a Host update would: the surface is already built.
    create = bundle["messages"][0]["createSurface"]
    # The catalog's bar chart takes 20 rows (a Flow Report's limit); a Widget's own 16 is
    # checked by the compiler and by data_updates, not by the shape.
    create["dataModel"]["data"]["v0"] = [
        {"label": f"ZZQX-{4471 + index}", "value": index} for index in range(21)
    ]

    errors = data_shape_errors(bundle["messages"])

    assert [error.message for error in errors] == [
        "InsightChart_BarChart.items has 21 items; the catalog data shape allows "
        "1 to 20. Send a block inside that range, or split it across two components."
    ]
    # The partner API promises a refusal never echoes request data (D-13a).
    assert "ZZQX" not in errors[0].message
    assert errors[0].data_path == "/data/v0"


def test_a_comparison_table_takes_six_columns_and_a_previous_value_but_not_seven() -> None:
    """The 2026-09-23 widening: six columns, and an optional prior-period value per cell.

    A seventh column is refused with the catalog's own limit and a remedy the author can
    act on: split the table, keeping the row labels.
    """

    columns = [{"label": f"Metric {index}"} for index in range(10)]
    rows = [
        {
            "label": channel,
            "cells": [{"value": 100 + index, "previous": 90 + index} for index in range(10)],
        }
        for channel in ("Search", "Social", "Email")
    ]
    bundle = compile_widget(
        _request({"rows": rows, "columns": columns}),
        _surface('<ui-comparison rows="{$/rows}" columns="{$/columns}" />'),
        "test",
    )
    assert data_shape_errors(bundle["messages"]) == []

    data = bundle["messages"][0]["createSurface"]["dataModel"]["data"]
    data["v1"].append({"label": "ZZQX-7"})
    for row in data["v0"]:
        row["cells"].append({"value": 7})

    errors = data_shape_errors(bundle["messages"])
    remedy = (
        "Keep the rows and columns that carry the decision, or split a wide table into "
        "two tables that repeat the same row labels."
    )
    assert [error.data_path for error in errors] == [
        "/data/v0/0/cells",
        "/data/v0/1/cells",
        "/data/v0/2/cells",
        "/data/v1",
    ]
    assert errors[-1].message == (
        f"ComparisonTable_Default.columns has 11 items; the catalog data shape allows 1 to 10. {remedy}"
    )
    assert all(error.message.endswith(remedy) for error in errors)
    assert all("ZZQX" not in error.message for error in errors)


def _long_table(rows: int) -> dict[str, Any]:
    # Labels no refusal may repeat back (partner API section 6.4).
    return {
        "columns": [{"label": "Orders"}],
        "rows": [{"label": f"ZZQX-{index}", "cells": [{"value": 4471}]} for index in range(rows)],
    }


def test_a_widget_comparison_table_takes_twelve_rows_and_refuses_thirteen() -> None:
    """A Chat Widget table shows at most 12 rows, whatever the Atlas catalog allows.

    The catalog's table takes more rows for a Flow Report, so the Widget checks its own
    limit while compiling. The refusal is a ValueError, which is what sends a Widget
    answer back to the model for its one repair; a catalog shape error would only fail
    validation after the repair decision.
    """
    body = _surface('<ui-comparison rows="{$/rows}" columns="{$/columns}" />')
    bundle = compile_widget(_request(_long_table(12)), body, "test")
    assert validate_a2ui(bundle).status == "pass"

    with pytest.raises(ValueError) as refused:
        compile_widget(_request(_long_table(13)), body, "test")
    message = str(refused.value)
    assert message == (
        "<ui-comparison> has 13 rows; the limit is 12. Bind a list of at most 12 rows, or show "
        "the records in a ui-result-list, which takes any count."
    )
    assert "ZZQX" not in message and "4471" not in message


class _LongTableThenListClient:
    """First answer binds a 13-row table; the repair shows the rows as a result list."""

    def __init__(self) -> None:
        self.prompts: list[str] = []

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.prompts.append(user_prompt)
        body = (
            '<ui-comparison rows="{$/rows}" columns="{$/columns}" />'
            if len(self.prompts) == 1
            else '<ui-result-list source="{$/records}" title-path="title" />'
        )
        raw = f'<ui-surface><ui-column><ui-title value="{{$/title}}" />{body}</ui-column></ui-surface>'
        return ProviderTextResult(
            text=raw,
            run=ProviderRunResult(usage=UsageRecord(provider="stub-remote", model="test"), raw_text=raw),
        )


def test_a_widget_table_past_twelve_rows_is_sent_back_for_its_one_repair(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _LongTableThenListClient()
    monkeypatch.setattr(
        "littlepress_generation.widget.workflow.build_surface_authoring_client",
        lambda _settings: client,
    )
    data = {
        **_long_table(13),
        "title": "Orders by store",
        "records": [{"id": f"store-{index}", "title": f"Store {index}"} for index in range(13)],
    }

    result = create_widget_surface(_request(data), InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'))

    assert result.repair_count == 1
    assert "<ui-comparison> has 13 rows; the limit is 12." in client.prompts[1]
    assert result.validation_report.status == "pass"


def _bars(rows: int) -> dict[str, Any]:
    # Labels and values no refusal may repeat back (partner API section 6.4).
    return {
        "title": "Orders by store",
        "rows": [{"label": f"ZZQX-{index}", "orders": 4471 + index} for index in range(rows)],
    }


BAR_CHART = '<ui-chart source="{$/rows}" kind="bar" label-path="label" series-paths="orders" />'


def test_a_widget_bar_chart_takes_sixteen_rows_and_refuses_seventeen() -> None:
    """A Chat Widget bar chart shows at most 16 categories, whatever the Atlas catalog allows.

    The catalog's bar chart takes more rows for a Flow Report, so the Widget checks its own
    limit while compiling, with the same repair message it had when the catalog said 16.
    """
    assert WIDGET_MAX_BAR_ROWS == 16
    bundle = compile_widget(_request(_bars(16)), _surface(BAR_CHART), "test")
    assert validate_a2ui(bundle).status == "pass"

    message = _error(BAR_CHART, _bars(17))
    assert message == (
        '<ui-chart> kind="bar" has 17 rows; the limit is 16. '
        "Group the tail into one row or split into two charts."
    )
    assert "ZZQX" not in message and "4471" not in message


def _status_table(tone: str) -> dict[str, Any]:
    return {
        "columns": [{"label": "August data"}, {"label": "Revenue"}],
        "rows": [
            {
                "label": "Northwind",
                "cells": [{"value": "Submitted", "tone": "positive"}, {"value": 4200}],
            },
            {
                "label": "Harbor",
                "cells": [{"value": "Missing", "tone": tone, "highlight": True}, {"value": 0}],
            },
        ],
    }


def test_a_comparison_cell_takes_a_chip_tone() -> None:
    """Status cells (2026-09-25): any of the six chip tones, alone or with highlight."""

    for tone in ("default", "accent", "info", "positive", "warning", "danger"):
        bundle = compile_widget(
            _request(_status_table(tone)),
            _surface('<ui-comparison rows="{$/rows}" columns="{$/columns}" />'),
            "test",
        )
        assert data_shape_errors(bundle["messages"]) == [], tone
        assert validate_a2ui(bundle).status == "pass", tone


@pytest.mark.parametrize("tone", ["ZZQX-green", "neutral"])
def test_a_comparison_cell_with_an_unknown_tone_is_refused_without_echoing_it(tone: str) -> None:
    # neutral is the plain colour's old name: data the partner sends is checked as it is, and
    # only a tone written out in the markup is read under an old name.
    bundle = compile_widget(
        _request(_status_table(tone)),
        _surface('<ui-comparison rows="{$/rows}" columns="{$/columns}" />'),
        "test",
    )

    errors = data_shape_errors(bundle["messages"])

    assert [error.data_path for error in errors] == ["/data/v0/1/cells/0/tone"]
    assert errors[0].message.startswith(
        "ComparisonTable_Default.items[1].cells[0].tone must be one of 'default', 'accent', 'info', "
        "'positive', 'warning', 'danger'."
    )
    assert tone not in errors[0].message
    report = validate_a2ui(bundle)
    assert report.status != "pass"
    assert "catalog_shape_error" in [issue.code for issue in report.errors]


def test_a_comparison_column_takes_a_short_unit_and_refuses_a_long_one() -> None:
    """Column units (2026-09-25): display only, 1 to 16 characters."""

    data = {
        "columns": [{"label": "Revenue", "unit": "SGD"}, {"label": "Margin", "unit": "%"}],
        "rows": [{"label": "Search", "cells": [{"value": 12400}, {"value": 31.5}]}],
    }
    bundle = compile_widget(
        _request(data),
        _surface('<ui-comparison rows="{$/rows}" columns="{$/columns}" />'),
        "test",
    )
    assert data_shape_errors(bundle["messages"]) == []
    assert validate_a2ui(bundle).status == "pass"

    compiled = bundle["messages"][0]["createSurface"]["dataModel"]["data"]
    compiled["v1"][0]["unit"] = "ZZQX thousands of Singapore dollars"
    compiled["v1"][1]["unit"] = ""
    errors = data_shape_errors(bundle["messages"])

    assert [error.data_path for error in errors] == ["/data/v1/0/unit", "/data/v1/1/unit"]
    # The place inside the property: a long unit is not a table with too many columns.
    assert errors[0].message == (
        "ComparisonTable_Default.columns[0].unit is 35 characters; the catalog data shape allows 1 to 16. "
        "Write it shorter."
    )
    assert errors[1].message == (
        "ComparisonTable_Default.columns[1].unit is 0 characters; the catalog data shape allows 1 to 16. "
        "Write it out; it cannot be empty."
    )
    assert all("ZZQX" not in error.message for error in errors)


def test_data_shape_errors_also_guard_the_series_list_the_compiler_writes() -> None:
    bundle = compile_widget(
        _request({"traffic": TRAFFIC}),
        _surface('<ui-chart source="{$/traffic}" label-path="month" kind="bar" series-paths="web,app" />'),
        "test",
    )
    components = bundle["messages"][0]["createSurface"]["components"]
    chart = next(item for item in components if item["component"] == "InsightChart_BarChart")
    chart["seriesFields"] = []

    assert any("seriesFields" in error.path for error in data_shape_errors(bundle["messages"]))


# ------------------------------------------------------------------ streaming


def test_a_partial_surface_compiles_a_mapped_chart_while_the_model_is_still_writing() -> None:
    document = AuthoringDocument(
        format=WIDGET_LPML_FORMAT,
        root=WidgetLpmlFrontend()
        .parse(
            '<ui-surface><ui-column><ui-title value="Traffic" />'
            '<ui-chart source="{$/traffic}" label-path="month" kind="bar" variant="grouped" '
            'series-paths="web,app" series-labels="Web,App" /></ui-column></ui-surface>'
        )
        .root,
    )

    bundle = compile_partial_widget(
        _request({"traffic": TRAFFIC}), document, "test", None
    )
    components = bundle["messages"][0]["createSurface"]["components"]

    assert [item["component"] for item in components][-1] == "InsightChart_BarChart"
    assert components[-1]["seriesLabels"] == ["Web", "App"]


# --------------------------------------------------------------------- repair


class _MistypedFieldThenFixedClient:
    """First answer names a field that does not exist; the repair answer names the real one."""

    def __init__(self) -> None:
        self.prompts: list[str] = []

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.prompts.append(user_prompt)
        fields = "wep,app" if len(self.prompts) == 1 else "web,app"
        raw = (
            '<ui-surface><ui-column><ui-title value="{$/title}" />'
            '<ui-chart source="{$/traffic}" label-path="month" kind="bar" variant="grouped" '
            f'series-paths="{fields}" series-labels="Web,App" unit="visits" '
            'title="{$/title}" /></ui-column></ui-surface>'
        )
        return ProviderTextResult(
            text=raw,
            run=ProviderRunResult(
                usage=UsageRecord(provider="stub-remote", model="test"),
                raw_text=raw,
            ),
        )


def test_one_repair_round_turns_a_mistyped_series_field_into_a_drawable_chart(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client = _MistypedFieldThenFixedClient()
    monkeypatch.setattr(
        "littlepress_generation.widget.workflow.build_surface_authoring_client",
        lambda _settings: client,
    )

    result = create_widget_surface(
        _request({"traffic": TRAFFIC, "title": "Monthly traffic"}),
        InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'),
    )

    assert result.repair_count == 1
    assert 'no row has a field named "wep"' in client.prompts[1]
    assert result.validation_report.status == "pass"
    assert result.publish_policy.status == "publishable"
    components = result.a2ui["messages"][0]["createSurface"]["components"]
    chart = next(
        item for item in components if item["component"] == "InsightChart_BarChart"
    )
    assert chart["seriesFields"] == ["web", "app"]


# ------------------------------------------------ refusals never echo the data (D-13a)


@pytest.mark.parametrize(
    ("chart", "rows"),
    [
        (
            '<ui-chart source="{$/rows}" kind="pie" series-paths="value" />',
            [{"label": "Refunds", "value": 4471}, {"label": "Chargebacks", "value": -4471}],
        ),
        (
            '<ui-chart source="{$/rows}" kind="area" label-path="label" series-paths="open" />',
            [{"label": f"0{index}-01", "open": -4471} for index in range(1, 5)],
        ),
        (
            '<ui-chart source="{$/rows}" kind="bar" variant="stacked" series-paths="value" />',
            [{"label": f"Row {index}", "value": -4471} for index in range(3)],
        ),
        (
            '<ui-chart source="{$/rows}" kind="radar" series-paths="score" />',
            [{"label": f"Axis {index}", "score": 4471.0} for index in range(5)],
        ),
        (
            '<ui-chart source="{$/rows}" kind="pie" label-path="label" series-paths="value" />',
            [{"label": "ZZQX-4471", "value": 1}, {"label": "ZZQX-4471", "value": 2}],
        ),
    ],
    ids=["pie-negative", "area-negative", "stacked-negative", "radar-out-of-range", "duplicate-label"],
)
def test_a_chart_refusal_names_the_row_and_the_field_but_never_the_value(
    chart: str, rows: list[dict[str, Any]]
) -> None:
    """The repair text also reaches the caller as `error.details[].message`.

    the API reference promises a refusal never echoes request data. Every value fed
    in here is 4471, so a message that printed one back would fail on the digits alone.
    """
    message = _error(chart, {"rows": rows})
    assert "4471" not in message, message


@pytest.mark.parametrize("huge", [10**400, -(10**400)])
def test_chart_numbers_refuse_an_integer_no_float_holds_without_raising(huge: int) -> None:
    # A 401-digit JSON integer is a Python int; math.isfinite raised OverflowError on it.
    from littlepress_generation.lpml import authoring, catalog_controls
    from littlepress_generation.widget import compiler, data_updates, workflow

    for is_number in (compiler._is_series_number, data_updates._is_chart_number,
                      workflow._is_chart_number, authoring._is_finite_number):
        assert is_number(huge) is False, is_number
        assert is_number(12) is True and is_number(True) is False, is_number
    assert catalog_controls._finite(huge) is False
