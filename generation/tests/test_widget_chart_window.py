"""``window="last:N"`` on a line or area chart draws the latest N rows of a longer series.

A line or area chart in a Widget draws at most 31 rows (the catalog's ``maxItems``). Before
the window, 90 daily rows could only be refused, and the model dropped the trend chart. The
window is a tail slice of the bound list: the rows keep their order and values, and another
component bound to the same list still reads every row.
"""

from __future__ import annotations

from typing import Any

import pytest

from littlepress_generation.lpml import resolve_json_pointer
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.models import WidgetSurfaceRequest


def _days(count: int) -> list[dict[str, Any]]:
    return [{"day": f"D{index:03d}", "gmv": 1000 + index} for index in range(1, count + 1)]


def _bundle(markup: str, data: dict[str, Any]) -> dict[str, Any]:
    return compile_widget(
        WidgetSurfaceRequest(
            answer="Compiler policy test.", question="GMV over the last 90 days", data=data
        ),
        f'<ui-surface><ui-column><ui-title value="GMV" />{markup}</ui-column></ui-surface>',
        "test",
    )


def _drawn(bundle: dict[str, Any], component: str) -> list[Any]:
    """The rows one component reads from the runtime data model."""
    create = bundle["messages"][0]["createSurface"]
    found = next(item for item in create["components"] if item["component"] == component)
    rows = resolve_json_pointer(create["dataModel"], found["items"]["path"])
    assert isinstance(rows, list)
    return rows


def _error(markup: str, data: dict[str, Any]) -> str:
    with pytest.raises(ValueError) as failure:
        _bundle(markup, data)
    return str(failure.value)


LINE_30 = (
    '<ui-chart source="{$/days}" kind="line" label-path="day" series-paths="gmv" '
    'window="last:30" caption="Last 30 days" />'
)


@pytest.mark.parametrize("kind", ["line", "area"])
def test_a_windowed_chart_draws_the_latest_rows_in_source_order(kind: str) -> None:
    days = _days(90)
    bundle = _bundle(LINE_30.replace('kind="line"', f'kind="{kind}"'), {"days": days})

    component = "InsightChart_LineChart" if kind == "line" else "InsightChart_AreaChart"
    assert _drawn(bundle, component) == days[-30:]


def test_a_window_larger_than_the_rows_draws_every_row() -> None:
    days = _days(12)

    assert _drawn(_bundle(LINE_30, {"days": days}), "InsightChart_LineChart") == days


def test_a_table_bound_to_the_same_rows_keeps_every_row() -> None:
    rows = [
        {"label": f"D{index}", "value": index, "cells": [{"value": index}]}
        for index in range(1, 13)
    ]
    markup = (
        '<ui-chart source="{$/rows}" kind="line" series-paths="value" window="last:5" />'
        '<ui-comparison rows="{$/rows}" columns="{$/columns}" />'
    )
    bundle = _bundle(markup, {"rows": rows, "columns": [{"label": "Value"}]})

    assert [row["label"] for row in _drawn(bundle, "InsightChart_LineChart")] == [
        "D8", "D9", "D10", "D11", "D12"
    ]
    assert [row["label"] for row in _drawn(bundle, "ComparisonTable_Default")] == [
        f"D{index}" for index in range(1, 13)
    ]


def test_only_the_drawn_rows_must_carry_a_number() -> None:
    # An early day with no figure yet is outside the window, so the chart can draw.
    days = _days(90)
    days[0]["gmv"] = None

    assert _drawn(_bundle(LINE_30, {"days": days}), "InsightChart_LineChart") == days[-30:]


def test_a_problem_inside_the_window_names_the_row_in_the_source() -> None:
    days = _days(90)
    days[69]["gmv"] = None

    message = _error(LINE_30, {"days": days})

    assert 'row 70 has no numeric "gmv"' in message


def test_series_are_filled_from_the_drawn_rows() -> None:
    days = _days(90)
    for row in days[:60]:
        row["gmv"] = "n/a"
    markup = '<ui-chart source="{$/days}" kind="line" label-path="day" window="last:30" />'

    create = _bundle(markup, {"days": days})["messages"][0]["createSurface"]
    chart = next(c for c in create["components"] if c["component"] == "InsightChart_LineChart")

    assert chart["seriesFields"] == ["gmv"]


def test_too_many_rows_on_a_line_chart_suggest_the_window() -> None:
    message = _error(LINE_30.replace(' window="last:30"', ""), {"days": _days(90)})

    assert 'kind="line" has 90 rows; the limit is 31' in message
    assert 'window="last:31"' in message
    assert "caption" in message


def test_a_window_on_a_bar_chart_is_refused_with_what_to_do() -> None:
    markup = (
        '<ui-chart source="{$/days}" kind="bar" label-path="day" series-paths="gmv" '
        'window="last:10" />'
    )
    message = _error(markup, {"days": _days(12)})

    assert 'kind="bar" cannot take window' in message
    assert 'kind="line"' in message


def test_a_window_above_the_chart_limit_is_refused() -> None:
    message = _error(LINE_30.replace("last:30", "last:40"), {"days": _days(90)})

    assert 'window="last:40"' in message
    assert "the limit is 31" in message


@pytest.mark.parametrize("value", ["30", "last:0", "first:30", "last:-3", "{$/n}"])
def test_a_window_must_be_written_as_last_n(value: str) -> None:
    message = _error(LINE_30.replace("last:30", value), {"days": _days(20), "n": 3})

    assert 'window="last:N"' in message


def test_the_projection_plan_records_the_window() -> None:
    plan = _bundle(LINE_30, {"days": _days(90)})["_projection_plan"]

    assert [entry.get("window") for entry in plan["entries"]] == [30]
