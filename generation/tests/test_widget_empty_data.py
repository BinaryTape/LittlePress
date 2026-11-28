"""A whole-data component bound to an empty block is not drawn.

Decided 2026-09-21: "do not draw what is empty". A feed that carried no rows
today is ordinary in a daily report, so the component is skipped and the rest of the card
is built as authored. Before this, the empty array reached the Atlas data shape and became
a blocking ``catalog_shape_error`` that failed the whole card.

Every check here covers one decision the skip had to make, because each one can go wrong
on its own: which bindings count, what happens to the container left behind, what the note
says, and which components must survive an empty block anyway.
"""

from __future__ import annotations

from typing import Any

import pytest

from littlepress_generation.lpml import WIDGET_LPML_FORMAT, WidgetLpmlFrontend
from littlepress_foundation.contracts import AuthoringDocument
from littlepress_generation.lpml import AuthoringCompileError

from littlepress_generation.surface.models import QaReport
from littlepress_generation.surface.policy import evaluate_publish_policy
from littlepress_generation.surface.validation import validate_a2ui
from littlepress_generation.widget.compiler import (
    compile_widget,
    parse_widget_lpml,
)
from littlepress_generation.widget.models import (
    WidgetActionCapability,
    WidgetSurfaceRequest,
)
from littlepress_generation.widget.streaming import compile_partial_widget


ROWS = [
    {"label": "Paid search", "value": 1820},
    {"label": "Organic", "value": 910},
]


def _request(data: dict[str, Any], **extra: Any) -> WidgetSurfaceRequest:
    return WidgetSurfaceRequest(answer="Compiler policy test.",
        question="Show the supplied result",
        data=data,

        **extra,
    )


def _bundle(body: str, data: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return compile_widget(
        _request(data, **extra),
        f"<ui-surface>{body}</ui-surface>",
        "test",
    )


def _components(body: str, data: dict[str, Any], **extra: Any) -> list[dict[str, Any]]:
    bundle = _bundle(body, data, **extra)
    return list(bundle["messages"][0]["createSurface"]["components"])


def _names(body: str, data: dict[str, Any], **extra: Any) -> list[str]:
    return [component["component"] for component in _components(body, data, **extra)]


def _notes(body: str, data: dict[str, Any]) -> list[dict[str, str]]:
    return list(_bundle(body, data)["authoring"].get("notes", []))


def _error(body: str, data: dict[str, Any]) -> str:
    with pytest.raises(ValueError) as failure:
        _bundle(body, data)
    return str(failure.value)


# ------------------------------------------------------------------ every tag


EMPTY_BLOCKS = [
    ('<ui-chart source="{$/block}" kind="bar" />', "ui-chart"),
    ('<ui-metric-group source="{$/block}" />', "ui-metric-group"),
    ('<ui-timeline source="{$/block}" />', "ui-timeline"),
    ('<ui-result-list source="{$/block}" title-path="label" />', "ui-result-list"),
    ('<ui-comparison rows="{$/block}" columns="{$/columns}" />', "ui-comparison"),
]


@pytest.mark.parametrize(("markup", "tag"), EMPTY_BLOCKS)
def test_every_whole_data_component_is_skipped_when_its_block_is_empty(
    markup: str, tag: str
) -> None:
    data = {"block": [], "columns": [{"label": "This week"}]}
    body = f'<ui-column><ui-title value="Yesterday" />{markup}</ui-column>'

    assert _names(body, data) == ["LPStack_Default", "LPStack_Default", "LPText_Default"]
    assert [note["code"] for note in _notes(body, data)] == ["empty_data_component_skipped"]


def test_a_comparison_is_skipped_when_only_its_columns_are_empty() -> None:
    # Either half missing leaves the same thing behind: a table with nothing in it.
    data = {"rows": ROWS, "columns": []}
    body = (
        '<ui-comparison rows="{$/rows}" columns="{$/columns}" />'
        '<ui-text value="Nothing today" />'
    )

    assert _names(body, data) == ["LPStack_Default", "LPText_Default"]
    assert 'columns="{$/columns}"' in _notes(body, data)[0]["message"]


def test_a_block_with_rows_is_still_drawn() -> None:
    body = '<ui-metric-group source="{$/rows}" />'

    assert _names(body, {"rows": ROWS}) == ["LPStack_Default", "MetricStrip_MetricRow"]
    assert _notes(body, {"rows": ROWS}) == []


# --------------------------------------------------------- what stays an error


@pytest.mark.parametrize("markup", [
    '<ui-chart source="{$/missing}" kind="bar" />',
    '<ui-metric-group source="{$/rows}" heading="Results" caption="{$/missing}" />',
])
def test_a_path_that_does_not_exist_stays_the_error_it_was(markup: str) -> None:
    with pytest.raises(AuthoringCompileError) as failure:
        _bundle(markup, {"rows": ROWS})
    assert str(failure.value) == "The selected binding path does not exist in request.data."
    assert failure.value.code == "missing_binding"
    assert failure.value.path == "/missing"


@pytest.mark.parametrize("value", [None, {}, "", 0])
def test_a_block_that_is_not_a_list_stays_the_error_it_was(value: Any) -> None:
    # Only an empty list is a feed that did not arrive; anything else is authoring or
    # integration breakage the Host has to see.
    message = _error('<ui-chart source="{$/block}" kind="bar" />', {"block": value})

    assert message == "<ui-chart> source must resolve to an array."


def test_a_chart_with_rows_but_too_few_is_still_an_error() -> None:
    message = _error(
        '<ui-chart source="{$/block}" kind="line" />',
        {"block": ROWS[:1]},
    )

    assert "it needs at least 2" in message


# ------------------------------------------------------------ containers left


def test_a_card_left_holding_nothing_goes_with_the_component() -> None:
    body = '<ui-card><ui-chart source="{$/block}" kind="bar" /></ui-card><ui-text value="Done" />'

    assert _names(body, {"block": []}) == ["LPStack_Default", "LPText_Default"]


def test_nested_containers_left_holding_nothing_all_go() -> None:
    body = (
        '<ui-card><ui-column><ui-row>'
        '<ui-chart source="{$/block}" kind="bar" />'
        "</ui-row></ui-column></ui-card>"
        '<ui-text value="Done" />'
    )

    assert _names(body, {"block": []}) == ["LPStack_Default", "LPText_Default"]


def test_a_container_that_still_holds_something_stays() -> None:
    body = (
        '<ui-text value="Yesterday" />'
        '<ui-card><ui-title value="Channels" />'
        '<ui-chart source="{$/block}" kind="bar" /></ui-card>'
    )

    assert _names(body, {"block": []}) == [
        "LPStack_Default",
        "LPText_Default",
        "LPCard_Default",
        "LPText_Default",
    ]


def test_a_container_the_author_wrote_empty_is_left_exactly_as_it_was() -> None:
    # Nothing was skipped here, so the skip must change nothing at all.
    body = '<ui-text value="Done" /><ui-card />'

    assert _names(body, {"block": []}) == [
        "LPStack_Default",
        "LPText_Default",
        "LPCard_Default",
    ]


def test_a_tab_panel_keeps_its_place_even_when_it_empties() -> None:
    """Dropping a panel would renumber the tabs the author wrote, including
    initial-index, so an emptied panel stays and the tab bar is unchanged."""

    body = (
        "<ui-tabs>"
        '<ui-tab label="Channels"><ui-chart source="{$/block}" kind="bar" /></ui-tab>'
        '<ui-tab label="Notes"><ui-text value="All good" /></ui-tab>'
        "</ui-tabs>"
    )

    assert _names(body, {"block": []}) == [
        "LPStack_Default",
        "LPTabs_Default",
        "LPStack_Default",
        "LPStack_Default",
        "LPText_Default",
    ]


# ----------------------------------------------------------------- the notes


def test_the_note_names_the_component_and_the_path() -> None:
    body = '<ui-chart source="{$/channels}" kind="bar" /><ui-text value="Done" />'

    assert _notes(body, {"channels": []}) == [
        {
            "code": "empty_data_component_skipped",
            "message": (
                '<ui-chart> source="{$/channels}" is an empty list, so the component '
                "was not drawn; the rest of the Widget is unchanged."
            ),
        }
    ]


def test_a_skip_moves_neither_the_status_nor_the_publish_policy() -> None:
    bundle = _bundle(
        '<ui-chart source="{$/channels}" kind="bar" /><ui-text value="Done" />',
        {"channels": []},
    )
    report = validate_a2ui(bundle)

    assert report.status == "pass"
    assert report.errors == []
    assert report.warnings == []
    assert [(note.level, note.code) for note in report.notes] == [
        ("info", "empty_data_component_skipped")
    ]
    assert evaluate_publish_policy(report, QaReport(status="pass")).status == "publishable"


def test_a_clean_compile_still_carries_no_notes_key_at_all() -> None:
    # The 42 baked presets depend on this: an untouched bundle is byte-identical.
    assert "notes" not in _bundle('<ui-metric-group source="{$/rows}" />', {"rows": ROWS})[
        "authoring"
    ]


# -------------------------------------------------------------- host contract


def test_a_required_action_is_never_taken_off_the_card_by_a_skip() -> None:
    """An empty list with a required action on it keeps the component.

    The Host asked for that action to be present. Skipping the list would remove it
    silently, because the action contract was checked against the authored document.
    """

    action = WidgetActionCapability(name="order.select", label="Select")
    body = '<ui-result-list source="{$/block}" title-path="label" action="order.select" />'
    names = _names(
        body,
        {"block": []},
        allowed_actions=[action],
        required_actions=["order.select"],
    )

    assert "LPListRow_Default" in names


def test_an_optional_item_action_goes_with_its_empty_list() -> None:
    action = WidgetActionCapability(name="order.select", label="Select")
    body = (
        '<ui-result-list source="{$/block}" title-path="label" action="order.select" />'
        '<ui-text value="Nothing today" />'
    )
    names = _names(
        body,
        {"block": []},
        allowed_actions=[action],
    )

    assert names == ["LPStack_Default", "LPText_Default"]


# ------------------------------------------------------------------ streaming


def test_the_streaming_partial_skips_the_same_components() -> None:
    """A half-written document must not flash a card the final compile will not draw."""

    markup = (
        "<ui-surface><ui-column>"
        '<ui-title value="Yesterday" />'
        '<ui-chart source="{$/block}" kind="bar" />'
        "</ui-column></ui-surface>"
    )
    document = AuthoringDocument(
        format=WIDGET_LPML_FORMAT, root=parse_widget_lpml(markup)
    )
    bundle = compile_partial_widget(
        _request({"block": []}), document, "test", None
    )
    components = bundle["messages"][0]["createSurface"]["components"]

    assert [component["component"] for component in components] == [
        "LPStack_Default",
        "LPStack_Default",
        "LPText_Default",
    ]


def test_a_document_left_with_nothing_at_all_still_fails() -> None:
    """Every block empty means there is nothing to show, and saying so is honest."""

    message = _error('<ui-chart source="{$/block}" kind="bar" />', {"block": []})

    assert message == "A Widget surface needs visible content."


def test_the_frontend_still_parses_what_the_skip_rebuilt() -> None:
    # The skip copies nodes rather than mutating them, so the authored document the
    # repair prompt quotes back to the model is untouched.
    markup = (
        '<ui-surface><ui-card><ui-chart source="{$/block}" kind="bar" /></ui-card>'
        '<ui-text value="Done" /></ui-surface>'
    )
    root = WidgetLpmlFrontend().parse(markup).root
    compile_widget(_request({"block": []}), markup, "test")

    assert [child.tag for child in root.children] == ["ui-card", "ui-text"]
