"""The path list in the Widget prompt: what it names must be bindable as it is written."""

from __future__ import annotations

import re
from typing import Any

import pytest

from littlepress_generation.lpml import MISSING, read_source, resolve_json_pointer
from littlepress_generation.widget.answer_tables import prepare_answer_tables
from littlepress_generation.widget.binding_paths import binding_paths_section
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.models import WidgetSurfaceRequest
from widget_scenarios import list_widget_scenarios

MOVIES = {
    "city": "Berlin",
    "movies": [
        {"title": "Dune", "minutes": 166, "times": ["18:45", "21:30"], "note": "Sold out", "icon": "film"},
        {"title": "Heat", "minutes": 170, "times": ["20:10"], "icon": "film"},
    ],
}


def _listed(section: str) -> list[str]:
    """The lines that name paths, without the sentences that show what to avoid."""
    return [line for line in section.splitlines() if line.startswith("- ")]


@pytest.mark.parametrize("scenario", list_widget_scenarios(), ids=lambda scenario: scenario.id)
def test_every_listed_path_reads_something(scenario: Any) -> None:
    materials = prepare_answer_tables(scenario.request)
    data = materials.request.data
    lines = _listed(binding_paths_section(data, leave_out=materials.key))
    assert lines
    for line in lines:
        for pointer in re.findall(r"\{\$(/[^}]*)\}", line):
            assert read_source(data, "" if pointer == "/" else pointer) is not MISSING, pointer
        rows = re.search(r"^- \{\$(/[^}]*)\} is a list .*?row of a ui-list over it: (.*?)\. One item", line)
        if rows:
            items = read_source(data, "" if rows[1] == "/" else rows[1])
            for field in re.findall(r"\{\$\.(/[^}]*)\}", rows[2]):
                assert all(resolve_json_pointer(item, field) not in (MISSING, None) for item in items), field


def test_a_list_says_what_a_row_can_read_and_what_it_cannot() -> None:
    [_, movies, _] = _listed(binding_paths_section(MOVIES))
    assert movies == (
        "- {$/movies} is a list of 2 objects. In the row of a ui-list over it: {$./title}, {$./minutes}. "
        "One item alone: {$/movies/0/title}. Not in every item, so not for a row: {$./note}. "
        "A row cannot show the list inside an item (times): to show it, write the items one by one without "
        "ui-list, such as {$/movies/0/times/0}."
    )


def test_values_are_sorted_by_how_they_can_be_shown() -> None:
    section = binding_paths_section(
        {"name": "Ada", "paid": True, "at": "2026-05-02T09:30:00Z", "closed": None, "terms": "x" * 400, "tags": ["a", "b"]}
    )
    assert _listed(section)[:6] == [
        "- Text and numbers: {$/name}",
        "- True or false: {$/paid}",
        "- Raw times, to be said in words the way a reader would, 2026-05-02 09:30 UTC and never 2026-05-02T09:30:00Z: {$/at}",
        "- Long text, better summed up in words than bound: {$/terms}",
        "- No value in this data, so leave it out: {$/closed}",
        "- {$/tags} is a list of 2 plain values, not objects, so no ui-list: write them out as {$/tags/0} to "
        "{$/tags/1}. Whole, it fits only a chart's series-labels.",
    ]


@pytest.mark.parametrize(("count", "one_by_one"), [(2, True), (9, False)])
def test_a_raw_time_in_a_row_is_set_apart(count: int, one_by_one: bool) -> None:
    calls = [{"by": "Ada", "at": "2026-05-02T09:30:00Z"}] * count
    [line] = [line for line in _listed(binding_paths_section({"calls": calls})) if "{$/calls}" in line]
    assert "In the row of a ui-list over it: {$./by}. " in line
    assert "A row draws these raw times as they stand: {$./at}." in line
    assert ("write the items one by one without ui-list" in line) is one_by_one


def test_a_metric_group_is_offered_only_a_list_it_can_draw() -> None:
    ready = {"metrics": [{"label": "Open", "value": 3}, {"label": "Late", "value": 1}]}
    assert "It fits ui-metric-group." in binding_paths_section(ready)
    assert "none fits ui-metric-group" in binding_paths_section(MOVIES)
    # What the list offers compiles, and what it advises against is what the compiler refuses.
    compile_widget(_request(ready), '<ui-surface><ui-metric-group source="{$/metrics}" /></ui-surface>', "test")
    with pytest.raises(ValueError):
        compile_widget(_request(MOVIES), '<ui-surface><ui-metric-group source="{$/movies}" /></ui-surface>', "test")


def test_the_rule_against_mixing_uses_a_value_of_the_request() -> None:
    section = binding_paths_section({"order_id": "A-1", "total": 12, "due_date": "2 May"})
    assert 'write value="... 2 May ...", because value="... {$/due_date} ..." is refused' in section
    assert "data.total is {$/total}, never {$/data/total}" in section  # An id is a poor example to follow.


def test_tool_calls_are_listed_by_name() -> None:
    calls = [
        {"tool": "sales", "result": {"total": 3}},
        {"tool": "stock", "result": {"left": 1}},
        {"tool": "stock", "result": {"left": 2}},
    ]
    section = binding_paths_section(calls)
    assert _listed(section)[0] == "- Text and numbers: {$/sales/result/total}"
    assert "stock" not in section  # Called twice, so its name addresses neither call.


def test_names_an_attribute_cannot_hold_are_left_out_and_the_list_says_so() -> None:
    section = binding_paths_section({"a": 1, 'say "hi"': 2, "line\nbreak": 3, "{x}": 4})
    assert _listed(section)[0] == "- Text and numbers: {$/a}"
    assert "These are the first paths" in section and "Bind only these paths" not in section
    many = binding_paths_section({f"k{index}": index for index in range(500)})
    assert many.count("{$/k") < 130 and "These are the first paths" in many


@pytest.mark.parametrize("data", [None, {}, []])
def test_nothing_to_bind_adds_nothing(data: Any) -> None:
    assert "Text and numbers" not in binding_paths_section(data)
    if data != []:
        assert binding_paths_section(data) == ""


def _request(data: Any) -> WidgetSurfaceRequest:
    return WidgetSurfaceRequest(question="What is on?", answer="See below.", data=data)
