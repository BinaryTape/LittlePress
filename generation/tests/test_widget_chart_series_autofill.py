"""Fill an omitted series-paths from the request's own rows, or ask for it.

Every Atlas chart that names its series requires ``seriesFields`` (2026-09-24): JSON object
key order is not reliable once the bundle leaves Python, so no renderer may work the series
out for itself. The compiler still lets the model leave ``series-paths`` out, and settles
the order here, from the first row, while it still exists.
"""

from __future__ import annotations

import json
from typing import Any

import pytest

from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.models import WidgetSurfaceRequest


TRAFFIC = [
    {"month": "2026-04", "web": 1820, "app": 910},
    {"month": "2026-05", "web": 2010, "app": 1180},
    {"month": "2026-06", "web": 1970, "app": 1440},
]


def _components(chart: str, rows: list[Any]) -> list[dict[str, Any]]:
    bundle = compile_widget(
        WidgetSurfaceRequest(answer="Compiler policy test.",
            question="Show the supplied result", data={"rows": rows}
        ),
        f'<ui-surface><ui-column><ui-title value="Traffic" />{chart}</ui-column></ui-surface>',
        "test",
    )
    return bundle["messages"][0]["createSurface"]["components"]  # type: ignore[no-any-return]


def _chart(chart: str, rows: list[Any]) -> dict[str, Any]:
    return _components(chart, rows)[-1]


def _error(chart: str, rows: list[Any]) -> str:
    with pytest.raises(ValueError) as failure:
        _components(chart, rows)
    return str(failure.value)


def _assert_no_data_values(message: str, rows: list[Any]) -> None:
    """The partner's values never appear in a message; field names may."""
    for row in rows:
        for value in row.values():
            if isinstance(value, bool):
                continue
            if isinstance(value, (int, float)) and value in (0, 1):
                # Too short to search for; "1" appears in "row 1" and similar text.
                continue
            assert json.dumps(value).strip('"') not in message, (value, message)


# ----------------------------------------------------------------- happy path


def test_series_follow_the_first_rows_key_order_when_series_paths_is_omitted() -> None:
    chart = _chart('<ui-chart source="{$/rows}" kind="line" label-path="month" />', TRAFFIC)

    assert chart["component"] == "InsightChart_LineChart"
    assert chart["labelField"] == "month"
    assert chart["seriesFields"] == ["web", "app"]


def test_the_order_is_the_first_rows_order_not_an_alphabetical_one() -> None:
    # Swift would sort these and jsonb would reorder them by length; Python keeps the order
    # the partner wrote, and the compiled seriesFields carries it to every renderer.
    rows = [
        {"quarter": "Q1", "zeta": 3, "alpha": 2, "mid": 1},
        {"quarter": "Q2", "alpha": 5, "mid": 2, "zeta": 1},
    ]
    chart = _chart('<ui-chart source="{$/rows}" kind="bar" label-path="quarter" />', rows)

    assert chart["seriesFields"] == ["zeta", "alpha", "mid"]


def test_a_field_series_paths_cannot_spell_asks_for_series_paths() -> None:
    # "2025" is exactly the key a JavaScript client would move to the front, and the
    # authoring grammar cannot name it, so it is neither guessed nor silently dropped.
    rows = [
        {"quarter": "Q1", "2025": 1820, "plan": 2010},
        {"quarter": "Q2", "2025": 1970, "plan": 2150},
    ]
    message = _error('<ui-chart source="{$/rows}" kind="bar" label-path="quarter" />', rows)

    assert '"2025" cannot be written in series-paths' in message
    assert 'series-paths="plan"' in message
    _assert_no_data_values(message, rows)


def test_a_numeric_label_field_is_never_a_series() -> None:
    rows = [{"year": 2024, "spend": 12}, {"year": 2025, "spend": 15}]
    chart = _chart('<ui-chart source="{$/rows}" kind="line" label-path="year" />', rows)

    assert chart["labelField"] == "year"
    assert chart["seriesFields"] == ["spend"]


def test_the_default_label_and_value_rows_still_compile_to_one_series() -> None:
    rows = [{"label": "Inference", "value": 20269}, {"label": "Database", "value": 10135}]
    chart = _chart('<ui-chart source="{$/rows}" kind="pie" />', rows)

    assert chart["labelField"] == "label"
    assert chart["seriesFields"] == ["value"]


def test_a_scatter_reads_x_y_and_size_in_row_order() -> None:
    rows = [
        {"label": "Bulk export", "effort": 2, "impact": 8, "requests": 40},
        {"label": "SSO", "effort": 5, "impact": 9, "requests": 90},
    ]
    chart = _chart('<ui-chart source="{$/rows}" kind="scatter" />', rows)

    assert chart["component"] == "InsightChart_QuadrantMap"
    assert chart["seriesFields"] == ["effort", "impact", "requests"]


def test_series_labels_follow_the_filled_series_one_for_one() -> None:
    chart = _chart(
        '<ui-chart source="{$/rows}" kind="bar" label-path="month" series-labels="Web,App" />',
        TRAFFIC,
    )

    assert chart["seriesFields"] == ["web", "app"]
    assert chart["seriesLabels"] == ["Web", "App"]


def test_a_boolean_or_text_field_is_not_a_candidate() -> None:
    rows = [
        {"label": "A", "active": True, "note": "12", "count": 3},
        {"label": "B", "active": False, "note": "7", "count": 4},
    ]
    chart = _chart('<ui-chart source="{$/rows}" kind="bar" />', rows)

    assert chart["seriesFields"] == ["count"]


# ----------------------------------------------------------- explicit subset


def test_explicit_series_paths_pick_a_subset_even_next_to_a_total_or_an_id() -> None:
    rows = [
        {"account_id": 7, "month": "Jul", "web": 3, "app": 2, "total": 5},
        {"account_id": 7, "month": "Aug", "web": 4, "app": 1, "total": 5},
    ]
    chart = _chart(
        '<ui-chart source="{$/rows}" kind="bar" label-path="month" series-paths="app,web" />',
        rows,
    )

    assert chart["seriesFields"] == ["app", "web"]


# ------------------------------------------------------ ambiguous rows fail


def test_a_total_column_asks_for_series_paths_and_names_the_fields() -> None:
    rows = [
        {"month": "Jul", "web": 1820, "app": 910, "total": 2730},
        {"month": "Aug", "web": 2010, "app": 1180, "total": 3190},
    ]
    message = _error('<ui-chart source="{$/rows}" kind="bar" label-path="month" />', rows)

    assert 'kind="bar" has no series-paths' in message
    assert '"total" is the sum of the other number fields in every row' in message
    assert 'series-paths="web,app"' in message
    assert "Number fields in every row: web, app, total." in message
    _assert_no_data_values(message, rows)


def test_a_total_is_found_within_a_float_tolerance() -> None:
    rows = [
        {"label": "North region", "a": 0.1, "b": 0.2, "whole": 0.3},
        {"label": "South region", "a": 0.25, "b": 0.5, "whole": 0.75},
    ]
    message = _error('<ui-chart source="{$/rows}" kind="bar" />', rows)

    assert '"whole" is the sum' in message
    _assert_no_data_values(message, rows)


def test_two_equal_columns_are_not_a_total() -> None:
    # A total needs at least two parts; two identical series are just two series.
    rows = [{"label": "A", "plan": 3, "actual": 3}, {"label": "B", "plan": 5, "actual": 5}]

    assert _chart('<ui-chart source="{$/rows}" kind="bar" />', rows)["seriesFields"] == [
        "plan",
        "actual",
    ]


@pytest.mark.parametrize("field", ["id", "account_id", "ownerId"])
def test_an_identifier_field_asks_for_series_paths(field: str) -> None:
    rows = [
        {"label": "North", field: 101, "spend": 1820},
        {"label": "South", field: 102, "spend": 910},
    ]
    message = _error('<ui-chart source="{$/rows}" kind="bar" />', rows)

    assert f'"{field}" looks like an identifier' in message
    assert 'series-paths="spend"' in message
    _assert_no_data_values(message, rows)


@pytest.mark.parametrize("field", ["paid", "Identity", "idle", "valid"])
def test_a_field_that_only_contains_id_is_not_an_identifier(field: str) -> None:
    rows = [{"label": "A", field: 3}, {"label": "B", field: 4}]

    assert _chart('<ui-chart source="{$/rows}" kind="bar" />', rows)["seriesFields"] == [field]


def test_more_candidates_than_the_kind_draws_asks_for_series_paths() -> None:
    rows = [
        {"label": "Q1", "north": 11, "south": 12, "east": 13, "west": 14, "online": 15},
        {"label": "Q2", "north": 21, "south": 22, "east": 23, "west": 24, "online": 25},
    ]
    message = _error('<ui-chart source="{$/rows}" kind="bar" />', rows)

    assert 'the rows carry 5 number fields and kind="bar" draws at most 4' in message
    assert 'series-paths="north,south,east,west"' in message
    assert "Number fields in every row: north, south, east, west, online." in message
    _assert_no_data_values(message, rows)


def test_the_limit_is_the_kinds_own_series_maximum_from_the_catalog() -> None:
    # A pie draws one series, so two number fields are already ambiguous.
    rows = [
        {"label": "Damaged", "requests": 186, "refunds": 120},
        {"label": "Wrong size", "requests": 142, "refunds": 90},
    ]
    message = _error('<ui-chart source="{$/rows}" kind="pie" />', rows)

    assert 'kind="pie" draws at most 1' in message
    _assert_no_data_values(message, rows)


def test_a_field_missing_from_one_row_is_not_a_candidate() -> None:
    rows = [
        {"month": "Jul", "web": 1820, "app": 910},
        {"month": "Aug", "web": 2010},
        {"month": "Sep", "web": 1970, "app": 1440},
    ]
    # `app` is not in every row, so it is left out; `web` alone settles the chart.
    chart = _chart('<ui-chart source="{$/rows}" kind="line" label-path="month" />', rows)
    assert chart["seriesFields"] == ["web"]
    # Naming it anyway is the error it has always been.
    named = _error(
        '<ui-chart source="{$/rows}" kind="line" label-path="month" series-paths="web,app" />',
        rows,
    )
    assert 'row 2 has no numeric "app"' in named


def test_rows_with_no_field_in_every_row_ask_for_series_paths() -> None:
    rows = [{"month": "Jul", "web": 1820}, {"month": "Aug", "app": 1180}]
    message = _error('<ui-chart source="{$/rows}" kind="bar" label-path="month" />', rows)

    assert 'no field other than label-path "month" is a number in every row' in message
    assert "Number fields in every row: none." in message
    _assert_no_data_values(message, rows)


def test_series_labels_that_do_not_match_the_candidates_ask_for_series_paths() -> None:
    message = _error(
        '<ui-chart source="{$/rows}" kind="bar" label-path="month" series-labels="Web" />',
        TRAFFIC,
    )

    assert "series-labels has 1 entries for 2 number fields" in message
    assert 'series-paths="web,app"' in message
    _assert_no_data_values(message, TRAFFIC)


def test_bound_series_labels_are_counted_the_same_way() -> None:
    bundle_rows = {"rows": TRAFFIC, "names": ["Web", "App", "Store"]}
    with pytest.raises(ValueError) as failure:
        compile_widget(
            WidgetSurfaceRequest(answer="Compiler policy test.",
                question="Show the supplied result", data=bundle_rows
            ),
            '<ui-surface><ui-chart source="{$/rows}" kind="bar" label-path="month" '
            'series-labels="{$/names}" /></ui-surface>',
            "test",
        )
    assert "series-labels has 3 entries for 2 number fields" in str(failure.value)


def test_other_problems_are_reported_in_the_same_round() -> None:
    rows = [
        {"label": "North region", "web": 1820, "app": 910, "total": 2730},
        {"label": "South region", "web": 2010, "app": 1180, "total": 3190},
    ]
    message = _error('<ui-chart source="{$/rows}" kind="bar" variant="flat" />', rows)

    assert message.startswith("<ui-chart> has 2 problems")
    assert "variant" in message
    assert "has no series-paths" in message
    _assert_no_data_values(message, rows)
