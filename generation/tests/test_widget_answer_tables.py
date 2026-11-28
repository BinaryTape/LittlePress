"""Answer tables remain source text through preparation, compilation and data refresh."""
from __future__ import annotations

from copy import deepcopy
import json
from typing import Any

import pytest
from pydantic import SecretStr

from littlepress_generation.lpml import WidgetLpmlFrontend, resolve_json_pointer
from littlepress_foundation.contracts import CONTRACT_VERSION, GenerateRequest, HostActions
from littlepress_generation import DataUpdateRejected, compile_data_update
from littlepress_generation.config import InferenceSettings
from littlepress_generation.surface.validation import validate_a2ui
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget import workflow
from littlepress_generation.widget.answer_tables import answer_tables, prepare_answer_tables
from littlepress_generation.widget.compiler import compile_widget, widget_surface_id
from littlepress_generation.widget.foundation_adapter import (
    create_widget_artifact_result,
    widget_request_from_generate_request,
)
from littlepress_generation.widget.models import (
    WidgetActionCapability,
    WidgetActionPayloadBinding,
    WidgetSurfaceRequest,
)
from littlepress_generation.widget.streaming import compile_partial_widget

ANSWER = """Saved the workbook. Its package check passed.

### School comparison
| Stage | School | Rank | Note |
| --- | --- | --- | --- |
| **Primary** | School A or School B | 00012345678901234567890 | Pending confirmation |
| Secondary | `school_a_b` | 2*3*4 | Entrance exam, not an assigned school |

### Other choices
| Option | Details |
| --- | --- |
| A | A\\|B |
| B | |
"""


def request(data: Any = None) -> GenerateRequest:
    return GenerateRequest.model_validate({
        "contract_version": CONTRACT_VERSION, "request_id": "answer.tables", "question": "Display these tables",
        "answer": ANSWER, "data": data, "locale": "en", "footprint": "medium", "state": "success",
        "chrome": {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
        "actions": {"allowed": [], "required": []},
        "render_target": {"protocol": "a2ui", "protocol_version": "1.0", "capabilities": [],
                          "catalog": {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0"}},
    })


def test_cells_preserve_qualifications_numbers_and_code_without_parsing_prose() -> None:
    tables = answer_tables(ANSWER)
    assert len(tables) == 2
    assert tables[0].row_heading == "Stage"
    assert tables[0].columns == [{"label": "School"}, {"label": "Rank"}, {"label": "Note"}]
    assert tables[0].rows[0] == {"label": "Primary", "cells": [
        {"value": "School A or School B"}, {"value": "00012345678901234567890"},
        {"value": "Pending confirmation"},
    ]}
    assert tables[0].rows[1]["cells"] == [{"value": "school_a_b"}, {"value": "2*3*4"},
        {"value": "Entrance exam, not an assigned school"}]
    assert tables[1].rows == [{"label": "A", "cells": [{"value": "A|B"}]},
                              {"label": "B", "cells": [{"value": ""}]}]
    assert "passed" not in json.dumps([table.data() for table in tables])
    source = ANSWER.splitlines()
    assert source[tables[0].start_line - 1].startswith("| Stage")
    assert source[tables[0].end_line - 1].startswith("| Secondary")
    inline = answer_tables(r"""| Stage | Details |
| --- | --- |
| Middle school | District **Tier 2**; `a_b_c`; \`literal\` |
""")
    assert inline[0].rows[0]["cells"] == [{"value": "District Tier 2; a_b_c; `literal`"}]


def test_code_spans_keep_their_backslashes_and_close_their_quote() -> None:
    """A code span is literal: a trailing backslash is text, not an escape for the backtick."""
    path = answer_tables("| Action | State |\n| --- | --- |\n| `C:\\Users\\test\\` | Saved |\n")
    assert [table.rows for table in path] == [[{"label": "C:\\Users\\test\\",
                                               "cells": [{"value": "Saved"}]}]]
    pattern = answer_tables("| Pattern | Meaning |\n| --- | --- |\n| `\\[0-9\\]+` | Digits |\n")
    assert pattern[0].rows[0]["label"] == "\\[0-9\\]+"
    escaped = answer_tables("| Value | Note |\n| --- | --- |\n| a \\| b | literal pipe |\n")
    assert escaped[0].rows[0]["label"] == "a | b"


def test_a_heading_titles_only_the_table_directly_below_it() -> None:
    first = "### Check summary\n\n| Item | Value |\n| --- | --- |\n| A | 1 |\n"
    adjacent = first + "\n| Item | Value |\n| --- | --- |\n| B | 2 |\n"
    separated = first + "\nAdditional explanatory note.\n\n| Item | Value |\n| --- | --- |\n| B | 2 |\n"
    after_prose = "### Notes\n\nThis is ordinary paragraph prose.\n\n| Item | Value |\n| --- | --- |\n| B | 2 |\n"
    assert [table.title for table in answer_tables(first)] == ["Check summary"]
    assert [table.title for table in answer_tables(adjacent)] == ["Check summary", ""]
    assert [table.title for table in answer_tables(separated)] == ["Check summary", ""]
    assert [table.title for table in answer_tables(after_prose)] == [""]


@pytest.mark.parametrize("answer", [
    "```markdown\n```not-a-closing-fence\n| A | B |\n| --- | --- |\n| x | y |\n```",
    "| A | B |\n| --- | --- |\n| x | y |\n| missing |",
    "| A | B |\n| --- | --- |\n| x | y |\n| broken | `code |",
    "| A | B |\n| --- | --- |\n" + "| x | y |\n" * 13,
])
def test_ambiguous_over_capacity_and_fenced_materials_remain_unchanged(answer: str) -> None:
    original = WidgetSurfaceRequest(question="Show the result", answer=answer)
    assert answer_tables(answer) == []
    assert prepare_answer_tables(original).request is original
    assert original.answer == answer.strip()


def test_preparation_preserves_host_sources_and_excludes_non_object_inputs() -> None:
    data = {"__littlepress_answer_tables": "Host-owned value", "tools": [{"name": "file_check", "result": "pass"}]}
    original = WidgetSurfaceRequest(question="Show tables", answer=ANSWER, data=data)
    prepared = prepare_answer_tables(original)
    assert prepared.key == "__littlepress_answer_tables_"
    assert original.data == data and original.data is not prepared.request.data
    assert prepared.request.data["__littlepress_answer_tables"] == "Host-owned value"
    assert prepared.request.data["tools"] == data["tools"]
    assert prepared.prompt_sources()[0]["rows"] == "{$/__littlepress_answer_tables_/0/rows}"
    for excluded in ([{"name": "file_check", "result": "pass"}], "plain string", 0, False):
        candidate = original.model_copy(update={"data": excluded})
        assert prepare_answer_tables(candidate).request is candidate
    report = original.model_copy()
    report._report_projection = True
    assert prepare_answer_tables(report).request is report


def test_a_request_with_host_actions_still_keeps_its_answer_tables() -> None:
    """Adding a button to the card must not make an answer table disappear."""
    action = WidgetActionCapability(
        name="order.open", label="Open",
        payload_bindings={"order_id": WidgetActionPayloadBinding(source="data", path="/order_id")},
        payload_schema={"type": "object", "properties": {"order_id": {"type": "string"}},
                        "additionalProperties": False},
    )
    req = WidgetSurfaceRequest(question="Show tables", answer=ANSWER, data={"order_id": "o-1"},
                               allowed_actions=[action])
    prepared = prepare_answer_tables(req)
    assert len(prepared.tables) == 2 and prepared.key is not None
    markup = ('<ui-surface><ui-title value="Schools" />'
              f'<ui-comparison rows="{{$/{prepared.key}/0/rows}}" columns="{{$/{prepared.key}/0/columns}}" />'
              '<ui-button label="Open" action="order.open" /></ui-surface>')
    artifact = compile_widget(req, markup, "test")
    rendered = [component["component"] for component in artifact["messages"][0]["createSurface"]["components"]]
    assert "ComparisonTable_Default" in rendered and "LPButton_Default" in rendered


@pytest.mark.parametrize("binding", [
    "{$/__littlepress_answer_tables/0/rows/0/cells/1/value}",
    "/__littlepress_answer_tables/0/rows/0/cells/1/value",
])
def test_answer_snapshots_cannot_supply_kpis_in_final_or_partial_cards(binding: str) -> None:
    original = WidgetSurfaceRequest(question="Show the result", answer=ANSWER)
    markup = f'<ui-surface><ui-stat label="Verified rank" value="{binding}" /></ui-surface>'
    with pytest.raises(ValueError, match="Answer-table snapshots"):
        compile_widget(original, markup, "test")
    with pytest.raises(ValueError, match="Answer-table snapshots"):
        compile_partial_widget(original, WidgetLpmlFrontend().parse(markup), "test", None)


def test_a_bound_list_cannot_read_the_snapshot_either() -> None:
    """A repeating block would let an item-bound action run on snapshot rows."""
    original = WidgetSurfaceRequest(
        question="Show the result", answer=ANSWER, data={"n": 1},
        allowed_actions=[WidgetActionCapability(name="row.open", label="Open")],
    )
    markup = ('<ui-surface><ui-result-list source="{$/__littlepress_answer_tables/0/rows}" '
              'title-path="label" id-path="label" action="row.open" /></ui-surface>')
    with pytest.raises(ValueError, match="Answer-table snapshots"):
        compile_widget(original, markup, "test")


@pytest.mark.parametrize("strict", [True, False])
def test_answer_tables_do_not_change_whole_business_action_payloads(
    monkeypatch: pytest.MonkeyPatch, strict: bool,
) -> None:
    req = request({"order_id": "o-1"})
    req.actions = HostActions.model_validate({"allowed": [{
        "name": "order.open", "label": "Open", "risk": "low",
        "loading_behavior": "component", "invokes_model": False, "payload_bindings": {
            "context": {"source": "data", "path": ""}},
        "payload_schema": {"type": "object", "properties": {"context": {
            "type": "object", "properties": {"order_id": {"type": "string"}},
            "required": ["order_id"], "additionalProperties": not strict}},
            "required": ["context"], "additionalProperties": False},
    }], "required": ["order.open"]})
    markup = ('<ui-surface><ui-title value="Orders" />'
              '<ui-comparison rows="{$/__littlepress_answer_tables/0/rows}" '
              'columns="{$/__littlepress_answer_tables/0/columns}" />'
              '<ui-button label="Open" action="order.open" /></ui-surface>')

    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            return ProviderTextResult(text=markup, run=ProviderRunResult(
                usage=UsageRecord(provider="stub", model="action-source-test")))

    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda _: Client())
    result = create_widget_artifact_result(req, InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'))
    artifact, plan = result.artifact, result.projection_plan
    assert plan is not None
    created = artifact.messages[0]["createSurface"]
    button = next(c for c in created["components"] if c["component"] == "LPButton_Default")
    path = button["tapAction"]["event"]["context"]["context"]["path"]
    assert resolve_json_pointer(created["dataModel"], path) == {"order_id": "o-1"}
    table = next(c for c in created["components"] if c["component"] == "ComparisonTable_Default")
    assert table["items"] == answer_tables(ANSWER)[0].rows
    partial = compile_partial_widget(widget_request_from_generate_request(req),
                                    WidgetLpmlFrontend().parse(markup), "test", None)
    assert partial["messages"][0]["createSurface"]["dataModel"]["data"] == created["dataModel"]["data"]
    update = compile_data_update(req, {"order_id": "o-2"}, projection_plan=plan,
        surface_messages=artifact.messages, surface_id=artifact.surface_id, run_id=artifact.run_id,
        update_id="action.refresh", revision=1, source=artifact.source,
        catalog_id=artifact.catalog.id, catalog_version=artifact.catalog.version)
    refreshed = {**created["dataModel"], "data": update.messages[0]["updateDataModel"]["value"]}
    assert resolve_json_pointer(refreshed, path) == {"order_id": "o-2"}
    assert "__littlepress_answer_tables" not in json.dumps(refreshed)
    assert table["items"] == answer_tables(ANSWER)[0].rows


def test_frozen_answer_cells_keep_the_existing_displayed_data_budget() -> None:
    req = WidgetSurfaceRequest(question="Show the table", answer=(
        "| Item | Value |\n| --- | --- |\n| A | " + "X" * 8001 + " |"))
    bundle = compile_widget(req, '<ui-surface><ui-comparison '
        'rows="{$/__littlepress_answer_tables/0/rows}" '
        'columns="{$/__littlepress_answer_tables/0/columns}" /></ui-surface>', "test")
    report = validate_a2ui(bundle)
    assert any(issue.code == "text_budget_exceeded" for issue in report.errors)


def test_real_compiler_stream_and_refresh_keep_answer_tables_separate_from_business_data(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    req = request({"revenue": 100, "private": "UNUSED_PRIVATE_VALUE"})
    before = req.model_dump(mode="json")
    authored: list[str] = []

    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            payload = json.loads(user.split("\n\n", 1)[1])
            assert payload["answer"] == ANSWER.strip()
            assert payload["data"]["revenue"] == 100
            assert "format check" in developer
            sources = payload["answer_tables"]
            markup = '<ui-surface><ui-title value="School comparison" />'
            markup += '<ui-stat label="{$/__littlepress_answer_tables/0/title}" value="{$/revenue}" />'
            for source in sources:
                markup += f'<ui-comparison rows="{source["rows"]}" columns="{source["columns"]}" />'
            markup += '</ui-surface>'
            authored.append(markup)
            return ProviderTextResult(text=markup, run=ProviderRunResult(
                usage=UsageRecord(provider="stub", model="source-table-test")))

    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda _: Client())
    result = create_widget_artifact_result(req, InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'))
    artifact = result.artifact
    plan = result.projection_plan
    assert plan is not None
    created = artifact.messages[0]["createSurface"]
    tables = [c for c in created["components"] if c["component"] == "ComparisonTable_Default"]
    assert len(tables) == 2
    for component, expected in zip(tables, answer_tables(ANSWER), strict=True):
        assert component["items"] == expected.rows
        assert component["columns"] == expected.columns
    assert req.model_dump(mode="json") == before
    assert "UNUSED_PRIVATE_VALUE" not in artifact.model_dump_json()
    assert "Saved the workbook" not in artifact.model_dump_json()
    assert "answer_tables_key" not in artifact.model_dump_json()
    assert "__littlepress_answer_tables" not in artifact.model_dump_json()
    internal = widget_request_from_generate_request(req)
    assert artifact.surface_id == widget_surface_id(internal)
    partial = compile_partial_widget(internal, WidgetLpmlFrontend().parse(authored[0]), "test", None)
    partial_created = partial["messages"][0]["createSurface"]
    assert partial_created["surfaceId"] == artifact.surface_id
    assert partial_created["dataModel"]["data"] == created["dataModel"]["data"]

    def refresh(data: Any) -> Any:
        return compile_data_update(req, data, projection_plan=plan,
            surface_messages=artifact.messages, surface_id=artifact.surface_id, run_id=artifact.run_id,
            update_id="answer.tables.update", revision=1, source=artifact.source,
            catalog_id=artifact.catalog.id, catalog_version=artifact.catalog.version)

    updated = refresh({"revenue": 120}).messages[0]["updateDataModel"]["value"]
    replay = deepcopy(created["dataModel"])
    replay["data"] = updated
    for component, expected in zip(tables, answer_tables(ANSWER), strict=True):
        assert component["items"] == expected.rows
    assert 120 in updated.values()
    with pytest.raises(DataUpdateRejected, match="internal answer-table"):
        refresh({"revenue": 120, "__littlepress_answer_tables": "INJECTED_VALUE"})
    with pytest.raises(DataUpdateRejected):
        refresh([])
    assert req.model_dump(mode="json") == before
