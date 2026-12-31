"""Texts with the data's paths inside them: what a card shows, and what a refresh does with them.

``test_refresh_differential.py`` sends such cards through every mutation of their data; the
cases here are the values, the places a text may stand in, and what must never reach a Host.
"""

from __future__ import annotations

import json
from copy import deepcopy
from typing import Any

import pytest
from pydantic import SecretStr

from littlepress_contracts.contracts import GenerateRequest
from littlepress_generation import DataUpdateRejected, compile_data_update
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.lpml import LIST_ROW_TAP_CAPABILITY, WidgetLpmlFrontend
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget import workflow
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.filled_text import in_words, is_recipe, readable_time
from littlepress_generation.widget.foundation_adapter import create_widget_artifact_result
from littlepress_generation.widget.models import WidgetSurfaceRequest
from littlepress_generation.widget.streaming import compile_partial_widget

TARGET = {
    "protocol": "a2ui",
    "protocol_version": "1.0",
    "capabilities": [],
    "catalog": {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0"},
}
DATA: dict[str, Any] = {
    "order": {"id": "A-7", "date": "2026-05-02T09:30:00Z", "count": 3, "price": 12.50, "open": True, "note": None},
    "tags": ["new", "paid"],
    "goals": [
        {"player": "Kim", "minute": 12, "at": "2026-05-02T09:30:00Z", "note": "Header", "assists": ["Lin", "Noor"]},
        {"player": "Lee", "minute": 80, "at": "2026-05-02T00:00:00Z", "assists": []},
    ],
}


def _request(data: Any, *actions: dict[str, Any], locale: str = "en") -> GenerateRequest:
    allowed = [
        {"label": "Go", "risk": "low", "loading_behavior": "component", "invokes_model": False, **action}
        for action in actions
    ]
    return GenerateRequest.model_validate(
        {
            "contract_version": "1.0",
            "request_id": "filled.text",
            "question": "Show it",
            "locale": locale,
            "answer": None,
            "data": data,
            "actions": {"allowed": allowed, "required": []},
            "footprint": "medium",
            "state": "success",
            "chrome": {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
            "render_target": TARGET,
        }
    )


def _generate(markup: str, request: GenerateRequest) -> Any:
    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            return ProviderTextResult(
                text=f"<ui-surface>{markup}</ui-surface>",
                run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")),
            )

    settings = InferenceSettings(api_key=SecretStr("test"), base_url="https://example.invalid/v1", model="stub")
    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(workflow, "build_surface_authoring_client", lambda settings: Client())
        return create_widget_artifact_result(request, settings)


def _shown(markup: str, data: Any = DATA, *actions: dict[str, Any]) -> list[Any]:
    """The values the card reads, in reading order; a list stands for the rows of a ui-list."""
    return _runtime(_generate(markup, _request(data, *actions)).artifact.messages)


def _runtime(messages: list[Any]) -> list[Any]:
    return list(messages[0]["createSurface"]["dataModel"]["data"].values())


def _refresh(generated: Any, request: GenerateRequest, data: Any, plan: Any = None) -> list[Any]:
    artifact = generated.artifact
    update = compile_data_update(
        request,
        data,
        projection_plan=json.loads(json.dumps(plan or generated.projection_plan)),  # As the server stores it.
        surface_messages=artifact.messages,
        surface_id=artifact.surface_id,
        run_id=artifact.run_id,
        update_id="update.filled",
        revision=1,
        source=artifact.source,
        catalog_id=artifact.catalog.id,
        catalog_version=artifact.catalog.version,
    )
    return list(update.messages[0]["updateDataModel"]["value"].values())


def _row(body: str) -> str:
    return f'<ui-list source="{{$/goals}}"><ui-column>{body}</ui-column></ui-list>'


# ---- what a value looks like --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "shown"),
    [
        ("2026-05-02T09:30:00Z", "2026-05-02 09:30 UTC"),
        ("2026-05-02T09:30:45.123Z", "2026-05-02 09:30 UTC"),
        ("2026-05-02T09:30:00+08:00", "2026-05-02 09:30"),
        ("2026-05-02T09:30", "2026-05-02 09:30"),
        ("2026-05-02T00:00:00Z", "2026-05-02"),
        ("2026-05-02", None),
        ("2026-05-02T09:30:00Z/2026-05-03T09:30:00Z", None),
        ("Due 2026-05-02T09:30:00Z", None),
        (20260502, None),
    ],
)
def test_a_raw_time_is_said_the_way_a_reader_would(raw: Any, shown: str | None) -> None:
    assert readable_time(raw) == shown


@pytest.mark.parametrize(
    ("value", "words"),
    [
        ("Oslo", "Oslo"),
        (3, "3"),
        (3.0, "3"),
        (0.1, "0.1"),
        (1e21, "1000000000000000000000"),
        (-2.50, "-2.5"),
        (["a", 2, "2026-05-02T09:30:00Z"], "a · 2 · 2026-05-02 09:30 UTC"),
        (None, "—"),
        ("", "—"),
        (" \t ", "—"),
        ([], "—"),
        (True, None),
        ({"a": 1}, None),
        ([["a"]], None),
        ([True], None),
    ],
)
def test_a_value_among_words(value: Any, words: str | None) -> None:
    assert in_words(value) == words


# ---- where a text may hold paths -----------------------------------------------------------------


@pytest.mark.parametrize(
    ("markup", "shown"),
    [
        (
            '<ui-caption value="Due {$/order/date} · {$/order/count} items" />',
            ["Due 2026-05-02 09:30 UTC · 3 items"],
        ),
        ('<ui-title value="Order {$/order/id}" role="title" />', ["Order A-7"]),
        ('<ui-text value="{$/order/price} EUR, note: {$/order/note}" />', ["12.5 EUR, note: —"]),
        ('<ui-text value="{$/tags}: {$/tags/0}" />', ["new · paid: new"]),
        ('<ui-stat label="Order {$/order/id}" value="{$/order/count}" unit="of {$/order/count}" />', ["Order A-7", 3, "of 3"]),
        ('<ui-chip label="{$/order/count} left" />', ["3 left"]),
        # One value alone, when a card shows it badly as it is.
        ('<ui-text value="{$/order/date}" />', ["2026-05-02 09:30 UTC"]),
        ('<ui-stat label="Next" value="{$/order/date}" />', ["2026-05-02 09:30 UTC"]),
        ('<ui-text value="{$/tags}" />', ["new · paid"]),
        # Any other value alone is read as it always was.
        ('<ui-text value="{$/order/id}" /><ui-stat label="N" value="{$/order/count}" />', ["A-7", 3]),
        # True or false has a word only after a label.
        ('<ui-text value="Order {$/order/id} · Open: {$/order/open}" />', ["Order A-7 · Open: yes"]),
        ('<ui-text value="{$/order/open}" />', [True]),
        # The same text twice is one text.
        ('<ui-text value="No. {$/order/id}" /><ui-caption value="No. {$/order/id}" />', ["No. A-7"]),
    ],
)
def test_a_text_is_filled_from_the_data(markup: str, shown: list[Any]) -> None:
    assert sorted(map(str, _shown(markup))) == sorted(map(str, shown))


def test_a_row_fills_its_text_from_its_own_item_and_from_the_top() -> None:
    [rows] = _shown(
        _row(
            '<ui-text value="{$./player} ({$./minute}) of order {$/order/id}" /><ui-caption value="{$./at}" />'
            '<ui-caption value="Note: {$./note}, assists: {$./assists}" />'
        )
    )
    assert [list(row.values()) for row in rows] == [
        ["Kim (12) of order A-7", "2026-05-02 09:30 UTC", "Note: Header, assists: Lin · Noor"],
        ["Lee (80) of order A-7", "2026-05-02", "Note: —, assists: —"],
    ]


@pytest.mark.parametrize(("locale", "words"), [("en-SG", ["yes", "no"]), ("zh-CN", ["是", "否"])])
def test_true_and_false_after_a_label_are_said_in_the_language_of_the_card(locale: str, words: list[str]) -> None:
    data = {"runs": [{"done": True}, {"done": False}]}
    markup = '<ui-list source="{$/runs}"><ui-row><ui-text value="完成：{$./done}" /></ui-row></ui-list>'
    request = _request(data, locale=locale)
    generated = _generate(markup, request)
    [rows] = _runtime(generated.artifact.messages)
    assert [list(row.values()) for row in rows] == [[f"完成：{word}"] for word in words]
    [rows] = _refresh(generated, request, {"runs": [{"done": False}]})
    assert [list(row.values()) for row in rows] == [[f"完成：{words[1]}"]]


def test_true_and_false_are_left_to_the_author_in_a_language_without_words_for_them() -> None:
    with pytest.raises(ValueError, match="entire attribute value"):
        _generate('<ui-text value="Payé : {$/paid}" />', _request({"paid": True}, locale="fr"))


def test_an_item_without_a_value_others_have_shows_a_dash() -> None:
    data = {"runs": [{"km": 5, "note": "Hot", "tag": "race"}, {"km": None, "note": None}, {"km": 12.5}]}
    [rows] = _shown(
        '<ui-list source="{$/runs}"><ui-column><ui-stat label="km" value="{$./km}" /><ui-caption value="{$./note}" />'
        '<ui-chip label="{$./tag}" /></ui-column></ui-list>',
        data,
    )
    assert [list(row.values()) for row in rows] == [[5, "Hot", "race"], ["—", "—", "—"], [12.5, "—", "—"]]
    # A field no item has is a mistake, not a gap.
    assert "no item of {$/runs} has it" in _refused(
        '<ui-list source="{$/runs}"><ui-row><ui-text value="{$./km}" /></ui-row></ui-list>', {"runs": [{"km": None}]}
    )


def test_a_list_inside_an_item_of_another_list_is_filled_too() -> None:
    data = {"orders": [{"id": "A", "items": [{"name": "Tea", "n": 2}]}, {"id": "B", "items": []}]}
    [orders] = _shown(  # The inner list is read from inside its order, as any nested list is.
        '<ui-list source="{$/orders}"><ui-row><ui-text value="Order {$./id}" /></ui-row></ui-list>'
        '<ui-list source="{$/orders/0/items}"><ui-row><ui-text value="{$./n} × {$./name}" /></ui-row></ui-list>',
        data,
    )
    text = "__littlepress_text_0"
    assert orders == [{text: "Order A", "items": [{text: "2 × Tea"}]}, {text: "Order B"}]


def test_tool_calls_are_read_by_name_and_a_bare_list_only_in_rows() -> None:
    calls = [{"tool": "geo", "result": {"region": "EU"}}, {"tool": "kpi", "result": {"n": 3}}]
    assert _shown('<ui-text value="{$/kpi/result/n} in {$/geo/result/region}" />', calls) == ["3 in EU"]
    rows = [{"a": 1}, {"a": 2}]
    [shown] = _shown('<ui-list source="{$/}"><ui-row><ui-text value="No. {$./a}" /></ui-row></ui-list>', rows)
    assert [list(row.values()) for row in shown] == [["No. 1"], ["No. 2"]]
    # There is nowhere beside a bare list to keep a text of the whole card.
    assert "entire attribute value" in _refused('<ui-text value="First: {$/0/a}" />', rows)


def _refused(markup: str, data: Any = DATA, **options: Any) -> str:
    request = WidgetSurfaceRequest(question="q", answer="a", data=data)
    with pytest.raises(ValueError) as failure:
        compile_widget(request, f"<ui-surface>{markup}</ui-surface>", "test", **options)
    assert "__littlepress" not in str(failure.value)
    return str(failure.value)


@pytest.mark.parametrize(
    ("markup", "message"),
    [
        # A value words cannot hold.
        ('<ui-text value="Order {$/order/open}" />', "entire attribute value"),
        ('<ui-text value="Order: {$/order}" />', "entire attribute value"),
        # What is not words is still one whole path.
        ('<ui-stat label="Total" value="{$/order/price} EUR" />', "<ui-stat> value must use one complete {$...} binding"),
        ('<ui-progress label="Done" value="{$/order/count}%" />', "<ui-progress> value must use one complete {$...} binding"),
        ('<ui-chip label="Paid" tone="is-{$/order/id}" />', "entire attribute value"),
        # A path that reads nothing is named, not the words around it.
        ('<ui-text value="Due {$/order/due}" />', "does not exist in request.data"),
        (_row('<ui-text value="By {$./club}" />'), "no item of {$/goals} has it. The items carry: assists, at, minute, note, player."),
        ('<ui-text value="By {$./player}" />', "not inside a ui-list row"),
        # A dash says nothing as the name of a figure, a button or an image.
        (_row('<ui-stat label="{$./note}" value="{$./minute}" />'), "item 2 of {$/goals} has no value there"),
    ],
)
def test_what_cannot_be_filled_is_refused_as_before(markup: str, message: str) -> None:
    assert message in _refused(markup)


def test_a_report_keeps_the_strict_reading() -> None:
    assert "entire attribute value" in _refused('<ui-text value="Order {$/order/id}" />', project_data=False)
    assert "does not exist" in _refused('<ui-text value="{$/data/order/id}" />', project_data=False)


# ---- misspelt paths ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("written", "meant"),
    [
        ("{$/data/order/id}", "{$/order/id}"),
        ("{$/order.id}", "{$/order/id}"),
        ("{$/data.goals[1].player}", "{$/goals/1/player}"),
        ("{$/tags[0]}", "{$/tags/0}"),
        ("No. {$/data/order/id}", "No. {$/order/id}"),
        ("No. {/order/id}, {.order.count} items", "No. {$/order/id}, {$/order/count} items"),
    ],
)
def test_a_path_that_can_mean_only_one_place_is_read_as_that_place(written: str, meant: str) -> None:
    assert _shown(f'<ui-text value="{written}" />') == _shown(f'<ui-text value="{meant}" />')


@pytest.mark.parametrize(
    "written",
    ["{$/player}", "{$/goals/player}", "{$/data/goals/player}", "{$.player}", "{./player}", "{/player}", "{\\$./player}"],
)
def test_a_misspelt_path_in_a_row_reads_the_row(written: str) -> None:
    [rows] = _shown(_row(f'<ui-text value="{written}" />'))
    assert rows == [{"player": "Kim"}, {"player": "Lee"}]


def test_a_path_that_exists_is_never_read_as_another() -> None:
    data = {"data": {"id": "inner"}, "id": "outer", "a.b": "dotted", "a": {"b": "nested"}, "rows": [{"id": "row"}]}
    assert _shown('<ui-text value="{$/data/id}" />', data) == ["inner"]
    assert _shown('<ui-text value="{$/a.b}" />', data) == ["dotted"]
    [_, top] = _shown('<ui-list source="{$/rows}"><ui-row><ui-meta value="{$./id}" /><ui-text value="{$/id}" /></ui-row></ui-list>', data)
    assert top == "outer"
    # Where both have the name, a leading dot means the row.
    [rows] = _shown('<ui-list source="{$/rows}"><ui-row><ui-text value="{$.id}" /></ui-row></ui-list>', data)
    assert rows == [{"id": "row"}]


def test_words_in_braces_are_not_a_path() -> None:
    assert _shown('<ui-text value="{$/order/id}" /><ui-text value="Write {tags} or {/nothing} here" />') == ["A-7"]


def test_an_empty_block_is_left_out_whatever_way_its_path_is_written() -> None:
    markup = '<ui-text value="{$/n}" /><ui-chart source="{$/data/rows}" kind="bar" label-path="label" series-paths="v" />'
    request = _request({"n": 1, "rows": []})
    generated = _generate(markup, request)
    assert _runtime(generated.artifact.messages) == [1]
    with pytest.raises(DataUpdateRejected) as refusal:
        _refresh(generated, request, {"n": 1, "rows": [{"label": "A", "v": 1}]})
    assert (refusal.value.code, refusal.value.path) == ("regenerate_required", "/rows")


# ---- after a refresh, and what a Host receives ---------------------------------------------------

RECIPE: dict[str, Any] = {"key": "__littlepress_text", "texts": [], "rows": [], "flags": ["yes", "no"]}
CARD = (
    '<ui-caption value="Due {$/order/date} · {$/order/count} items" /><ui-text value="{$/tags}" />'
    + _row('<ui-text value="{$./player}: {$./minute} min" /><ui-caption value="Note: {$./note}" />')
)


def test_a_refresh_fills_the_texts_again() -> None:
    request = _request(DATA)
    generated = _generate(CARD, request)
    new = deepcopy(DATA)
    new["order"] = {**new["order"], "date": "2026-06-01T00:00:00Z", "count": 1}
    new["tags"] = ["sent"]
    new["goals"] = [{"player": "Noor", "minute": 3, "note": "Volley"}]
    due, tags, rows = _refresh(generated, request, new)
    assert (due, tags) == ("Due 2026-06-01 · 1 items", "sent")
    assert [list(row.values()) for row in rows] == [["Noor: 3 min", "Note: Volley"]]


def test_a_refresh_may_name_the_tools_or_list_their_calls() -> None:
    first, second = ({"tool": "order", "result": {"no": no}} for no in "AB")
    for data, new in (([first], {"order": second}), ({"order": first}, [second])):
        request = _request(data)
        generated = _generate('<ui-text value="Order {$/order/result/no}" />', request)
        assert _refresh(generated, request, new) == ["Order B"]


def test_words_in_the_row_of_an_empty_list_are_there_when_its_items_come() -> None:
    # A tappable list that carries a required action stays on the card while it has no items.
    pick = {
        "name": "pick",
        "payload_schema": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"], "additionalProperties": False},
        "payload_bindings": {"id": {"source": "item", "path": "/id"}},
    }
    plain = _request({"slots": []}, pick)
    request = plain.model_copy(
        update={
            "actions": plain.actions.model_copy(update={"required": ["pick"]}),
            "render_target": plain.render_target.model_copy(update={"capabilities": [LIST_ROW_TAP_CAPABILITY]}),
        }
    )
    markup = '<ui-list source="{$/slots}" action="pick"><ui-row><ui-text value="From {$./at}" /></ui-row></ui-list>'
    generated = _generate(markup, request)
    [rows] = _refresh(generated, request, {"slots": [{"id": "a", "at": "2026-05-02T09:30:00Z"}]})
    assert rows == [{"__littlepress_text_0": "From 2026-05-02 09:30 UTC", "id": "a"}]


@pytest.mark.parametrize(
    ("path", "change", "code", "at"),
    [
        (("order", "date"), None, "missing_binding", "/order/date"),
        (("tags",), {"a": 1}, "invalid_binding_type", "/tags"),
        (("order", "count"), True, "invalid_binding_type", "/order/count"),
        (("goals", 0, "player"), {"first": "Kim"}, "invalid_binding_type", "/goals/0/player"),
    ],
)
def test_a_refresh_is_refused_at_the_source_a_text_reads(path: tuple[Any, ...], change: Any, code: str, at: str) -> None:
    request = _request(DATA)
    generated = _generate(CARD, request)
    new = deepcopy(DATA)
    holder: Any = new
    for step in path[:-1]:
        holder = holder[step]
    if change is None:
        del holder[path[-1]]
    else:
        holder[path[-1]] = change
    with pytest.raises(DataUpdateRejected) as refusal:
        _refresh(generated, request, new)
    assert (refusal.value.code, refusal.value.path) == (code, at)
    assert "littlepress" not in str(refusal.value) and "{$" not in str(refusal.value)


@pytest.mark.parametrize(
    "recipe",
    [
        "text",
        {**RECIPE, "key": "other"},
        {**RECIPE, "flags": ["maybe"]},
        {**RECIPE, "texts": ["a"]},
        {**RECIPE, "texts": [[{"path": "/a", "field": "/a"}]]},
        {**RECIPE, "texts": [[{"path": 1}]]},
        {**RECIPE, "texts": [[{"path": "/a", "figure": "yes"}]]},
        {**RECIPE, "texts": [[{"field": "/a", "required": 1}]]},
        {**RECIPE, "rows": [{"texts": []}]},
        {"key": "__littlepress_text", "texts": []},
    ],
)
def test_a_damaged_recipe_asks_for_a_new_generation(recipe: Any) -> None:
    assert is_recipe(RECIPE) and not is_recipe(recipe)
    request = _request(DATA)
    generated = _generate(CARD, request)
    plan = deepcopy(generated.projection_plan)
    assert is_recipe(plan["validation"]["filled_text"])
    plan["validation"]["filled_text"] = recipe
    with pytest.raises(DataUpdateRejected) as refusal:
        _refresh(generated, request, DATA, plan)
    assert refusal.value.code == "regenerate_required"


def _copies(name: str, source: str, path: str) -> dict[str, Any]:
    return {
        "name": name,
        "payload_schema": {"type": "object", "properties": {"copy": {}}, "required": ["copy"], "additionalProperties": False},
        "payload_bindings": {"copy": {"source": source, "path": path}},
    }


@pytest.mark.parametrize("path", ["", "/goals", "/goals/0"])
def test_an_action_that_copies_a_list_never_carries_a_text(path: str) -> None:
    send = _copies("send", "data", path)
    markup = _row('<ui-text value="{$./player}" /><ui-caption value="{$./at}" />') + '<ui-button label="Go" action="send" />'
    messages = _generate(markup, _request(DATA, send)).artifact.messages
    assert "__littlepress" not in json.dumps(messages)
    # Without a place for the text, the time stays as it is, and words around a path are refused.
    assert DATA["goals"][0]["at"] in json.dumps(messages)
    with pytest.raises(ValueError, match="entire attribute value"):
        _generate(markup.replace("{$./at}", "At {$./at}"), _request(DATA, send))


def test_an_action_on_an_item_that_copies_its_inner_list_never_carries_a_text() -> None:
    data = {"orders": [{"id": "A", "items": [{"name": "Tea", "at": "2026-05-02T09:30:00Z"}]}]}
    markup = (
        '<ui-list source="{$/orders}"><ui-row><ui-text value="Order {$./id}" /><ui-button label="Go" action="send" /></ui-row></ui-list>'
        '<ui-list source="{$/orders/0/items}"><ui-row><ui-text value="{$./at}" /></ui-row></ui-list>'
    )
    messages = _generate(markup, _request(data, _copies("send", "item", "/items"))).artifact.messages
    [outer, *_] = _runtime(messages)
    assert outer[0]["items"] == data["orders"][0]["items"]
    assert "Order A" in outer[0].values()


def test_data_that_already_uses_the_private_name_is_read_as_it_is() -> None:
    data = {"__littlepress_text": ["mine"], "id": "A-7"}
    assert _shown('<ui-text value="No. {$/id}" />', data) == ["No. A-7"]


def test_a_streamed_partial_shows_the_filled_text() -> None:
    document = WidgetLpmlFrontend().parse(f"<ui-surface>{CARD}</ui-surface>")
    request = WidgetSurfaceRequest(question="q", answer="a", data=DATA)
    partial = compile_partial_widget(request, document, "test", frozenset())
    assert _runtime(partial["messages"]) == _shown(CARD)
