"""A refresh reads a row id the way the compiler does: blank is no identity."""

from typing import Any

import pytest

from littlepress_generation.lpml import FoundationCompileError, project_widget_data, refresh_widget_data
from littlepress_foundation.contracts import HostActions

LIST: list[dict[str, Any]] = [
    {"id": "root", "component": "lp.stack", "children": {"componentId": "row", "path": "/data/items"}},
    {"id": "row", "component": "lp.list-row", "itemId": {"path": "id"}, "title": {"path": "title"}},
]


@pytest.mark.parametrize("blank", ["", "   ", "\t\n"])
def test_a_refresh_refuses_a_blank_row_id_at_its_place(blank: str) -> None:
    data = {"items": [{"id": "a", "title": "A"}, {"id": "b", "title": "B"}]}
    plan = project_widget_data(data, LIST, HostActions(allowed=[], required=[])).plan
    with pytest.raises(FoundationCompileError) as caught:
        refresh_widget_data({"items": [{"id": blank, "title": "A"}, {"id": "b", "title": "B"}]}, plan)
    assert (caught.value.code, caught.value.path) == ("invalid_item_id", "/items/0/id")
    assert refresh_widget_data({"items": [{"id": " a ", "title": "A"}]}, plan) == {"v0": [{"id": " a ", "title": "A"}]}


@pytest.mark.parametrize(
    "rows, path, message",
    [
        ([{"title": "A"}, {"id": "b", "title": "B"}], "/items/0/id", "A repeated row has no ID."),
        ([{"id": 7, "title": "A"}, {"id": "b", "title": "B"}], "/items/0/id", "A repeated row ID must be non-empty text."),
        ([{"id": "b", "title": "A"}, {"id": "b", "title": "B"}], "/items/1/id", "A repeated row ID repeats an earlier row's ID; IDs must be unique."),
    ],
)
def test_every_row_id_problem_has_one_code_and_says_which_it_is(
    rows: list[dict[str, Any]], path: str, message: str
) -> None:
    """Missing, non-text, blank and repeated IDs share `invalid_item_id`, as at generation."""
    data = {"items": [{"id": "a", "title": "A"}, {"id": "b", "title": "B"}]}
    plan = project_widget_data(data, LIST, HostActions(allowed=[], required=[])).plan
    with pytest.raises(FoundationCompileError) as caught:
        refresh_widget_data({"items": rows}, plan)
    assert (caught.value.code, caught.value.path, str(caught.value)) == ("invalid_item_id", path, message)
