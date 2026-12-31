"""Refresh frozen source reads without leaking or replacing the component tree."""
from __future__ import annotations

from copy import deepcopy
from typing import Any
import pytest
from pydantic import SecretStr

from littlepress_generation.lpml import resolve_json_pointer
from littlepress_contracts.contracts import ArtifactSource, GenerateRequest
from littlepress_generation import DataUpdateRejected, compile_data_update, validate_component_limits
from littlepress_generation.config import InferenceSettings
from littlepress_generation.widget.foundation_adapter import create_widget_artifact_result


def request(data: Any) -> GenerateRequest:
    return GenerateRequest.model_validate({
        "contract_version": "1.0", "request_id": "refresh.test", "question": "Show revenue",
        "locale": "en", "data": data, "actions": {"allowed": [], "required": []},
        "footprint": "medium", "state": "success",
        "chrome": {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
        "render_target": {"protocol": "a2ui", "protocol_version": "1.0", "capabilities": [],
            "catalog": {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0"}},
    })


def update(req: GenerateRequest, result: Any, data: Any) -> Any:
    artifact = result.artifact
    return compile_data_update(req, data, projection_plan=result.projection_plan,
        surface_messages=artifact.messages, surface_id=artifact.surface_id, run_id=artifact.run_id,
        update_id="update.test", revision=1, source=artifact.source,
        catalog_id=artifact.catalog.id, catalog_version=artifact.catalog.version)


def test_named_sources_relocate_after_tool_array_reordering() -> None:
    data = [{"tool": "sales_today", "result": {"revenue": 120}},
            {"tool": "sales_yesterday", "result": {"revenue": 100}}]
    req = request(data)
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    changed = [{"tool": "sales_yesterday", "result": {"revenue": 110}},
               {"tool": "sales_today", "result": {"revenue": 130}}]
    refreshed = update(req, result, changed)
    assert refreshed.messages[0]["updateDataModel"]["value"] == {"v0": 130, "v1": 110}
    assert result.artifact.messages[0]["createSurface"]["dataModel"]["data"] == {"v0": 120, "v1": 100}
    assert req.data == data


@pytest.mark.parametrize("changed", [
    [{"tool": "missing", "result": {"revenue": 1}}],
    [{"tool": "sales_today", "result": {"revenue": {"secret": "ZZQX-sensitive"}}}],
    [{"tool": "sales_today", "result": {"revenue": 1}}, {"tool": "sales_today", "result": {"revenue": 2}}],
    [{"tool": "sales_today", "result": {}}],
])
def test_invalid_refresh_refuses_without_changing_artifact_or_echoing_values(changed: Any) -> None:
    req = request([{"tool": "sales_today", "result": {"revenue": 120}}])
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    before = result.artifact.model_dump(mode="json")
    with pytest.raises(DataUpdateRejected) as error:
        update(req, result, changed)
    assert "ZZQX-sensitive" not in str(error.value)
    assert result.artifact.model_dump(mode="json") == before


def test_refresh_copies_only_template_fields_and_stable_ids_for_new_rows() -> None:
    req = request({"items": [{"id": "a", "title": "A", "meta": "First", "secret": "ZZQX"}]})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    value = update(req, result, {"items": [
        {"id": "b", "title": "B", "meta": "Second", "secret": "ZZQX2"},
        {"id": "a", "title": "A", "meta": "Updated", "secret": "ZZQX3"},
    ]}).messages[0]["updateDataModel"]["value"]
    assert next(iter(value.values())) == [{"id": "b", "title": "B", "meta": "Second"},
                                         {"id": "a", "title": "A", "meta": "Updated"}]
    with pytest.raises(DataUpdateRejected):
        update(req, result, {"items": [{"id": "a", "title": "A", "meta": "1"}, {"id": "a", "title": "B", "meta": "2"}]})


@pytest.mark.parametrize(("source", "maximum"), [("shares", 6), ("metrics", 12), ("series", 16), ("rows", 12)])
def test_refresh_enforces_the_compiled_component_row_limits(source: str, maximum: int) -> None:
    def data(count: int) -> dict[str, Any]:
        rows = [{"label": str(i), "value": i + 1} for i in range(count)]
        if source == "metrics":
            rows = [{"label": str(i), "value": str(i)} for i in range(count)]
        if source == "rows":
            return {"columns": [{"label": "Value"}], "rows": [{"label": str(i), "cells": [{"value": i}]} for i in range(count)]}
        return {"title": "Revenue", source: rows}
    req = request(data(3))
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    update(req, result, data(maximum))
    with pytest.raises(DataUpdateRejected):
        update(req, result, data(maximum + 1))


def test_refresh_keeps_chart_series_fields_and_all_bindings_resolvable() -> None:
    req = request({"title": "Revenue", "series": [{"label": "A", "orders": 1}, {"label": "B", "orders": 2}]})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    with pytest.raises(DataUpdateRejected):
        update(req, result, {"title": "Revenue", "series": [{"label": "A", "sales": 1}, {"label": "B", "sales": 2}]})
    value = update(req, result, {"title": "Revenue", "series": [{"label": "A", "orders": 3}, {"label": "B", "orders": 4}]}).messages[0]["updateDataModel"]["value"]
    created = deepcopy(result.artifact.messages[0]["createSurface"])
    created["dataModel"]["data"] = value
    chart = next(item for item in created["components"] if item["component"].startswith("InsightChart_"))
    assert resolve_json_pointer(created["dataModel"], chart["items"]["path"])[0]["orders"] == 3
    validate_component_limits([{ "createSurface": created}], value)


def _refreshed_rows(result: Any, value: Any, component: str) -> Any:
    created = deepcopy(result.artifact.messages[0]["createSurface"])
    created["dataModel"]["data"] = value
    found = next(item for item in created["components"] if item["component"] == component)
    return resolve_json_pointer(created["dataModel"], found["items"]["path"])


def test_refresh_of_a_windowed_chart_draws_the_latest_rows(authored_result: Any) -> None:
    def days(count: int) -> list[dict[str, Any]]:
        return [{"day": f"D{index:03d}", "gmv": index} for index in range(1, count + 1)]
    markup = ('<ui-chart kind="line" source="{$/days}" label-path="day" series-paths="gmv" '
              'window="last:30" />')
    req, result = authored_result({"days": days(90)}, markup)

    # 95 rows are more than a line chart draws; the window still takes the latest 30.
    value = update(req, result, {"days": days(95)}).messages[0]["updateDataModel"]["value"]

    assert _refreshed_rows(result, value, "InsightChart_LineChart") == days(95)[-30:]


def test_refresh_keeps_every_row_for_a_table_that_shares_a_windowed_chart_source(
        authored_result: Any) -> None:
    def rows(count: int) -> list[dict[str, Any]]:
        return [{"label": f"D{index}", "value": index, "cells": [{"value": index}]}
                for index in range(1, count + 1)]
    markup = ('<ui-chart kind="line" source="{$/rows}" series-paths="value" window="last:5" />'
              '<ui-comparison rows="{$/rows}" columns="{$/columns}" />')
    columns = [{"label": "Value"}]
    req, result = authored_result({"rows": rows(8), "columns": columns}, markup)

    value = update(req, result, {"rows": rows(12), "columns": columns}).messages[0]["updateDataModel"]["value"]

    assert _refreshed_rows(result, value, "InsightChart_LineChart") == [
        {"label": row["label"], "value": row["value"]} for row in rows(12)[-5:]]
    assert [row["label"] for row in _refreshed_rows(result, value, "ComparisonTable_Default")] == [
        row["label"] for row in rows(12)]



def test_update_is_one_pinned_data_message_without_components() -> None:
    req = request({"title": "Revenue", "summary": "Latest result"})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    refreshed = update(req, result, {"title": "Revenue", "summary": "Updated result", "unused": "ZZQX"})
    assert len(refreshed.messages) == 1
    message = refreshed.messages[0]
    assert set(message) == {"version", "updateDataModel"}
    assert message["version"] == result.artifact.messages[0]["version"]
    assert message["updateDataModel"]["path"] == "/data"
    assert "createSurface" not in message and "updateComponents" not in message
    assert "ZZQX" not in refreshed.model_dump_json()
    assert refreshed.revision == 1


@pytest.mark.parametrize("bad", [True, False, float("nan"), float("inf"), -float("inf"), "ZZQX-string", None])
def test_every_chart_series_requires_a_finite_number(bad: Any) -> None:
    rows = [{"label": "A", "revenue": 1, "spend": 2}, {"label": "B", "revenue": 3, "spend": 4}]
    req = request({"title": "Revenue", "series": rows})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    for index in range(2):
        for field in ("revenue", "spend"):
            changed = deepcopy(rows)
            changed[index][field] = bad
            with pytest.raises(DataUpdateRejected) as error:
                update(req, result, {"title": "Revenue", "series": changed})
            assert "ZZQX-string" not in str(error.value)


@pytest.mark.parametrize("source", ["shares", "metrics", "series", "items"])
def test_empty_existing_blocks_refresh_without_deleting_the_layout(source: str) -> None:
    rows = [{"label": "A", "value": 1}, {"label": "B", "value": 2}]
    if source == "items":
        rows = [{"id": "a", "title": "A", "meta": "First"}, {"id": "b", "title": "B", "meta": "Second"}]
    req = request({"title": "Revenue", source: rows})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    original = deepcopy(result.artifact.messages)
    refreshed = update(req, result, {"title": "Revenue", source: []})
    assert [] in refreshed.messages[0]["updateDataModel"]["value"].values()
    assert result.artifact.messages == original


def test_pie_nonempty_block_below_minimum_is_rejected_by_its_original_source_path() -> None:
    req = request({"title": "Revenue", "shares": [{"label": "A", "value": 1}, {"label": "B", "value": 2}]})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    with pytest.raises(DataUpdateRejected) as error:
        update(req, result, {"title": "Revenue", "shares": [{"label": "A", "value": 1}]})
    assert error.value.path == "/shares"


def test_unused_fields_may_disappear_but_selected_paths_must_remain() -> None:
    req = request({"title": "Revenue", "summary": "Stable result", "unused": "ZZQX"})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    update(req, result, {"title": "Revenue", "summary": "Updated"})
    with pytest.raises(DataUpdateRejected):
        update(req, result, {"title": "Revenue"})



def test_refresh_can_clear_a_root_collection_without_new_generation_material() -> None:
    req = request([{"id": "a", "title": "Alpha"}])
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    refreshed = update(req, result, [])
    assert refreshed.messages[0]["updateDataModel"]["value"] == {"v0": []}
    assert req.data == [{"id": "a", "title": "Alpha"}]
    with pytest.raises(ValueError, match="missing_material"):
        request([])


@pytest.fixture
def authored_result(monkeypatch: pytest.MonkeyPatch) -> Any:
    """Use real compilation with fixed authoring, without any model request."""
    from littlepress_generation.harness.models import UsageRecord
    from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
    from littlepress_generation.widget import workflow

    def build(data: Any, markup: str, **fields: Any) -> tuple[GenerateRequest, Any]:
        class Client:
            def generate_text(self, developer: str, user: str) -> ProviderTextResult:
                return ProviderTextResult(text=f'<ui-surface>{markup}</ui-surface>',
                    run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")))
        monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: Client())
        req = GenerateRequest.model_validate({**request(data).model_dump(mode="json"), **fields})
        return req, create_widget_artifact_result(req, InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'))
    return build


@pytest.mark.parametrize(("kind", "count", "bad"), [("radar", 5, -0.1), ("radar", 5, 1.1), ("pie", 2, -1)])
def test_refresh_preserves_chart_business_ranges(authored_result: Any, kind: str, count: int, bad: float) -> None:
    rows = [{"label": str(index), "first": 0.5, "second": 0.6} for index in range(count)]
    fields = "first" if kind == "pie" else "first,second"
    markup = f'<ui-chart kind="{kind}" source="{{$/rows}}" series-paths="{fields}" />'
    req, result = authored_result({"rows": rows}, markup)
    before = result.artifact.model_dump(mode="json")
    for index in range(count):
        for field in fields.split(","):
            changed = deepcopy(rows)
            changed[index][field] = bad
            with pytest.raises(DataUpdateRejected) as error:
                update(req, result, {"rows": changed})
            assert error.value.path.startswith("/rows")
            assert result.artifact.model_dump(mode="json") == before
    update(req, result, {"rows": rows})
    if kind == "radar":
        boundary = deepcopy(rows)
        for row in boundary:
            row.update(first=0, second=1)
        update(req, result, {"rows": boundary})
    else:
        zero = deepcopy(rows)
        for row in zero:
            row["first"] = 0
        with pytest.raises(DataUpdateRejected, match="every slice is 0"):
            update(req, result, {"rows": zero})


@pytest.mark.parametrize("title_field", ["title", "event"])
@pytest.mark.parametrize("bad", [None, 42, "", "   "])
def test_refresh_requires_readable_timeline_titles(authored_result: Any, title_field: str, bad: Any) -> None:
    rows = [{title_field: "Opened"}, {title_field: "Finished"}]
    req, result = authored_result({"history": rows},
        f'<ui-timeline source="{{$/history}}" title-path="{title_field}" />')
    changed = deepcopy(rows)
    if bad is None:
        del changed[1][title_field]
    else:
        changed[1][title_field] = bad
    with pytest.raises(DataUpdateRejected) as error:
        update(req, result, {"history": changed})
    assert error.value.path.startswith("/history")
    update(req, result, {"history": []})


_SELECT = '<ui-select field-id="choice" value="{$/choice}" options="{$/options}" label="Choice" />'
_GROUP = '<ui-checkbox-group field-id="choice" value="{$/choice}" options="{$/options}" label="Choice" />'
_SLIDER = '<ui-slider field-id="value" value="{$/value}" min="0" max="10" step="2" label="Value" />'
_ONE_OPTION = [{"value": "a", "label": "A"}]


@pytest.mark.parametrize(("markup", "data", "changed", "code", "path"), [
    (_SELECT, {"choice": "a", "options": _ONE_OPTION}, {"choice": "missing", "options": _ONE_OPTION}, "invalid_prop", "/choice"),
    (_SELECT, {"choice": "a", "options": _ONE_OPTION}, {"choice": "", "options": []}, "invalid_prop", "/options"),
    (_SELECT, {"choice": "a", "options": _ONE_OPTION},
     {"choice": "a", "options": [{"value": str(i), "label": str(i)} for i in range(51)]}, "invalid_prop", "/options"),
    (_SELECT, {"choice": "a", "options": _ONE_OPTION},
     {"choice": "a", "options": [{"value": "a", "label": "A", "note": "extra"}]}, "invalid_prop", "/options/0"),
    (_SLIDER, {"value": 4}, {"value": 12}, "invalid_prop", "/value"),
    (_SLIDER, {"value": 4}, {"value": 3}, "invalid_prop", "/value"),
    (_GROUP, {"choice": ["a"], "options": _ONE_OPTION}, {"choice": ["missing"], "options": _ONE_OPTION}, "invalid_prop", "/choice/0"),
    (_GROUP, {"choice": ["a"], "options": _ONE_OPTION}, {"choice": ["a", "a"], "options": _ONE_OPTION}, "invalid_prop", "/choice/1"),
    ('<ui-timeline source="{$/steps}" />', {"steps": [{"title": "A", "state": "done"}, {"title": "B", "state": "current"}]},
     {"steps": [{"title": "A", "state": "bogus"}, {"title": "B", "state": "current"}]}, "invalid_items", "/steps/0/state"),
    ('<ui-chart kind="bar" source="{$/rows}" />', {"rows": [{"label": "A", "value": 1}, {"label": "B", "value": 2}]},
     {"rows": [{"label": "A", "value": 1}, {"label": "A", "value": 2}]}, "component_value_invalid", "/rows"),
    ('<ui-text value="{$/text}" />', {"text": "Short"}, {"text": "X" * 8001}, "text_budget_exceeded", ""),
    ('<ui-image source="{$/url}" alt="Product" />', {"url": "https://example.test/image.png"},
     {"url": "data:text/plain,not-an-image"}, "unsafe_resource", "/url"),
])
def test_refresh_reuses_initial_component_value_checks(
        authored_result: Any, markup: str, data: Any, changed: Any, code: str, path: str) -> None:
    req, result = authored_result(data, markup)
    before = result.artifact.model_dump(mode="json")
    with pytest.raises(DataUpdateRejected) as error:
        update(req, result, changed)
    assert (error.value.code, error.value.path) == (code, path)
    assert "{$" not in str(error.value)
    assert result.artifact.model_dump(mode="json") == before
    update(req, result, data)


def test_refresh_validation_does_not_enforce_final_submit_schema_on_editable_initial_values(authored_result: Any) -> None:
    action = {"name": "form.submit", "label": "Submit", "risk": "low", "loading_behavior": "component", "invokes_model": False,
        "payload_schema": {"type": "object", "properties": {"name": {"type": "string", "enum": ["Final name"]}}, "required": ["name"], "additionalProperties": False},
        "payload_bindings": {"name": {"source": "data", "path": "/name"}}}
    req, result = authored_result({"name": ""},
        '<ui-form action="form.submit" submit-label="Submit"><ui-input field-id="name" value="{$/name}" label="Name" required="true" /></ui-form>',
        actions={"allowed": [action], "required": ["form.submit"]})
    update(req, result, {"name": "Still editing"})
    update(req, result, {"name": ""})


def test_private_refresh_declarations_store_no_original_prose_or_unselected_values() -> None:
    req = GenerateRequest.model_validate({**request({"revenue": 1, "unused": "ZZQX_PRIVATE_DATA"}).model_dump(mode="json"),
        "answer": "ZZQX_PRIVATE_ANSWER", "instructions": "ZZQX_PRIVATE_INSTRUCTIONS", "question": "ZZQX_PRIVATE_QUESTION"})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    import json
    private = json.dumps(result.projection_plan)
    for unused in ("ZZQX_PRIVATE_DATA", "ZZQX_PRIVATE_INSTRUCTIONS", "ZZQX_PRIVATE_QUESTION"):
        assert unused not in private
    assert "ZZQX_PRIVATE_ANSWER" in private  # This exact narrative is already visible in the artifact.
    assert "validation" not in result.artifact.model_dump_json()


def test_named_error_locations_are_reported_as_indices_in_submitted_json(authored_result: Any) -> None:
    raw = [{"tool": "sales", "result": {"count": 4}}, {"tool": "other", "result": {"count": 2}}]
    req, result = authored_result(raw, '<ui-slider field-id="count" value="{$/sales/result/count}" label="Count" min="0" max="10" step="2" />')
    changed = [raw[1], {"tool": "sales", "result": {"count": 3}}]
    with pytest.raises(DataUpdateRejected) as error:
        update(req, result, changed)
    assert error.value.code == "invalid_prop"
    assert error.value.path == "/1/result/count"


def test_frozen_authoring_keeps_static_text_as_declared(authored_result: Any) -> None:
    req, result = authored_result({"name": "A"}, '<ui-text value="Status: provisional" /><ui-input field-id="name" value="{$/name}" label="Display name" />')
    assert result.projection_plan["validation"]["root"]["children"][0]["attributes"]["value"] == "Status: provisional"
    update(req, result, {"name": "B"})


@pytest.mark.parametrize(("kind", "count"), [("pie", 2), ("bar", 2), ("radar", 5)])
def test_refresh_uses_frozen_inferred_series_and_ignores_unused_new_numbers(authored_result: Any, kind: str, count: int) -> None:
    rows = [{"label": str(index), "value": 0.5} for index in range(count)]
    req, result = authored_result({"rows": rows}, f'<ui-chart kind="{kind}" source="{{$/rows}}" />')
    changed = [{**row, **{f"rank{index}": index + 1 for index in range(8)}} for row in rows]
    refreshed = update(req, result, {"rows": changed})
    runtime = refreshed.messages[0]["updateDataModel"]["value"]
    assert list(runtime.values()) == [rows]
    assert result.projection_plan["validation"]["root"]["children"][0]["attributes"]["series-paths"] == "value"
    before = result.artifact.model_dump(mode="json")
    changed[0]["value"] = "not-a-number"
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, {"rows": changed})
    assert caught.value.path.startswith("/rows")
    assert result.artifact.model_dump(mode="json") == before


def test_refresh_omitted_blocks_stay_absent_when_their_source_stays_empty(authored_result: Any) -> None:
    req, result = authored_result({"title": "Current", "events": []},
        '<ui-text value="{$/title}" /><ui-timeline source="{$/events}" />')
    updated = update(req, result, {"title": "Updated", "events": [], "unused": {"secret": "ZZQX"}})
    assert updated.messages[0]["updateDataModel"]["value"] == {"v0": "Updated"}
    assert [node["tag"] for node in result.projection_plan["validation"]["root"]["children"]] == ["ui-text"]
    assert not any(component["component"] == "BenefitList_StepFlow" for component in result.artifact.messages[0]["createSurface"]["components"])


@pytest.mark.parametrize("old_declaration", ["missing_tag", "unknown_attribute_shape", "unsupported_catalog"])
def test_incompatible_stored_declarations_refuse_refresh_without_uncaught_errors(authored_result: Any, old_declaration: str) -> None:
    req, result = authored_result({"text": "Visible"}, '<ui-text value="{$/text}" />')
    before = result.artifact.model_dump(mode="json")
    if old_declaration == "unsupported_catalog":
        req = req.model_copy(update={"render_target": req.render_target.model_copy(update={
            "catalog": req.render_target.catalog.model_copy(update={"version": "ZZQX-old-catalog"})})})
    elif old_declaration == "missing_tag":
        result.projection_plan["validation"]["root"].pop("tag")
    else:
        result.projection_plan["validation"]["root"]["attributes"] = {"ZZQX-private": {"value": "secret"}}
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, {"text": "Updated"})
    assert caught.value.code == "regenerate_required"
    assert caught.value.path == ""
    assert "generate it again" in str(caught.value)
    assert "ZZQX" not in str(caught.value)
    assert result.artifact.model_dump(mode="json") == before


@pytest.mark.parametrize("bad_icon", ["ZZQX-secret-icon", "star"])
def test_refresh_icon_errors_keep_rule_and_source_location_without_echoing_value(authored_result: Any, bad_icon: str) -> None:
    req, result = authored_result({"items": [{"id": "a", "title": "A", "icon": "star"}]},
        '<ui-result-list source="{$/items}" title-path="title" icon-path="icon" id-path="id" />')
    # The second branch exercises a real icon excluded by the frozen candidate set.
    result.projection_plan["validation"]["allowed_icon_names"] = ["activity"]
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, {"items": [{"id": "a", "title": "A", "icon": bad_icon}]})
    assert bad_icon not in str(caught.value)
    assert "ui-result-list" in str(caught.value) and "item 0 icon" in str(caught.value)
    assert "Atlas icon name" in str(caught.value) or "candidate set" in str(caught.value)
    assert caught.value.path == "/items/0/icon"
    assert caught.value.code == "component_value_invalid"


def test_refresh_atlas_heading_accepts_a_different_displayable_scalar(authored_result: Any) -> None:
    data = {"heading": 2024, "metrics": [{"label": "A", "value": 1}, {"label": "B", "value": 2}]}
    req, result = authored_result(data, '<ui-metric-group source="{$/metrics}" heading="{$/heading}" />')
    refreshed = update(req, result, {**data, "heading": "Q3 2024"})
    assert "Q3 2024" in refreshed.messages[0]["updateDataModel"]["value"].values()


@pytest.mark.parametrize("named_array", [False, True])
def test_refresh_action_schema_errors_preserve_logical_payload_path_for_all_input_shapes(authored_result: Any, named_array: bool) -> None:
    def data(count: int) -> Any:
        envelope = {"tool": "sales", "result": {"count": count}}
        return [envelope] if named_array else {"sales": {"result": {"count": count}}}
    action = {"name": "sales.save", "label": "Save", "risk": "low", "loading_behavior": "component", "invokes_model": False,
        "payload_schema": {"type": "object", "properties": {"count": {"type": "integer", "minimum": 1}},
                           "required": ["count"], "additionalProperties": False},
        "payload_bindings": {"count": {"source": "data", "path": "/sales/result/count"}}}
    req, result = authored_result(data(2), '<ui-button label="Save" action="sales.save" />',
        actions={"allowed": [action], "required": ["sales.save"]})
    before = result.artifact.model_dump(mode="json")
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, data(0))
    assert caught.value.code == "invalid_action_payload"
    assert caught.value.path == "/actions/sales.save/payload/count"
    assert result.artifact.model_dump(mode="json") == before


def test_refresh_bare_failed_tool_pointer_stays_a_named_binding(authored_result: Any) -> None:
    req, result = authored_result([{"tool": "sales", "result": {"count": 1}}, {"tool": "ads", "error": "timeout"}],
        '<ui-text value="$/ads/error" />')
    assert result.artifact.messages[0]["createSurface"]["dataModel"]["data"] == {"v0": "timeout"}
    assert result.projection_plan["entries"][0]["source"] == "/ads/error"
    refreshed = update(req, result, [{"tool": "ads", "error": "retried"}, {"tool": "sales", "result": {"count": 2}}])
    assert refreshed.messages[0]["updateDataModel"]["value"] == {"v0": "retried"}


@pytest.mark.parametrize(("markup", "source", "rows"), [
    ('<ui-chart kind="bar" source="{$/rows}" />', "rows", [{"label": "A", "value": 1}, {"label": "B", "value": 2}]),
    ('<ui-chart kind="bar" source="  {$/rows}  " />', "rows", [{"label": "A", "value": 1}, {"label": "B", "value": 2}]),
    ('<ui-timeline source="{$/steps}" />', "steps", [{"title": "A"}, {"title": "B"}]),
    ('<ui-metric-group source="{$/metrics}" />', "metrics", [{"label": "A", "value": 1}, {"label": "B", "value": 2}]),
    ('<ui-result-list source="{$/items}" title-path="title" id-path="id" />', "items", [{"id": "a", "title": "A"}]),
    ('<ui-comparison columns="{$/columns}" rows="{$/rows}" />', "rows", [{"label": "A", "cells": [{"value": 1}]}]),
])
def test_refresh_refuses_new_content_for_a_previously_omitted_block(authored_result: Any, markup: str, source: str, rows: list[Any]) -> None:
    data = {"count": 1, source: [], "columns": [{"label": "Value"}]}
    req, result = authored_result(data, '<ui-stat label="Count" value="{$/count}" />' + markup)
    before = result.artifact.model_dump(mode="json")
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, {**data, "count": 2, source: rows})
    assert caught.value.code == "regenerate_required"
    assert caught.value.path == "/" + source
    assert "now has rows" in str(caught.value) and "generate it again" in str(caught.value)
    assert result.artifact.model_dump(mode="json") == before
    assert update(req, result, {**data, "count": 2}).messages[0]["updateDataModel"]["value"] == {"v0": 2}


_OMITTED_CHART = '<ui-stat label="Count" value="{$/count}" /><ui-chart kind="bar" source="{$/rows}" series-paths="v" />'


@pytest.mark.parametrize(("rows", "code"), [
    ("missing", "missing_binding"),
    (None, "invalid_binding"),
    ({}, "invalid_binding"),
    ("", "invalid_binding"),
    ([{"label": "A"}], "regenerate_required"),
])
def test_an_omitted_block_source_gets_generations_own_source_check(authored_result: Any, rows: Any, code: str) -> None:
    """Only rows ask for a new generation; a value generation would refuse is refused the same way."""
    req, result = authored_result({"count": 1, "rows": []}, _OMITTED_CHART)
    changed: dict[str, Any] = {"count": 2} if rows == "missing" else {"count": 2, "rows": rows}
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, changed)
    assert (caught.value.code, caught.value.path) == (code, "/rows")


@pytest.mark.parametrize(("changed", "code", "path"), [
    ([{"tool": "kpi", "result": {"count": 2}}, {"tool": "trend", "result": {"rows": []}},
      {"tool": "trend", "result": {"rows": [{"label": "A", "v": 1}, {"label": "B", "v": 2}]}}], "invalid_tool_source", ""),
    ([{"tool": "kpi", "result": {"count": 2}}], "invalid_tool_source", ""),
    ([{"tool": "kpi", "result": {"count": 2}}, {"tool": "trend", "error": {"message": "timeout"}}], "missing_binding", "/1/result/rows"),
    ([{"tool": "trend", "result": {"rows": [{"label": "A", "v": 1}]}}, {"tool": "kpi", "result": {"count": 2}}],
     "regenerate_required", "/0/result/rows"),
])
def test_an_omitted_tool_block_refuses_a_repeated_or_missing_tool_like_generation(
        authored_result: Any, changed: Any, code: str, path: str) -> None:
    raw = [{"tool": "kpi", "result": {"count": 1}}, {"tool": "trend", "result": {"rows": []}}]
    req, result = authored_result(raw,
        '<ui-stat label="Count" value="{$/kpi/result/count}" /><ui-chart kind="bar" source="{$/trend/result/rows}" series-paths="v" />')
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, changed)
    assert (caught.value.code, caught.value.path) == (code, path)
    if code == "invalid_tool_source":
        assert "/trend/result/rows" in str(caught.value)


def test_omitted_comparison_reuses_the_same_multiple_source_empty_condition(authored_result: Any) -> None:
    req, result = authored_result({"count": 1, "columns": [], "rows": []},
        '<ui-column><ui-stat label="Count" value="{$/count}" /><ui-comparison columns="{$/columns}" rows="{$/rows}" caption="ZZQX-hidden-literal" /></ui-column>')
    plan = result.projection_plan
    assert "ZZQX" not in str(plan)
    assert update(req, result, {"count": 2, "columns": [{"label": "Value"}], "rows": []}).messages[0]["updateDataModel"]["value"] == {"v0": 2}
    with pytest.raises(DataUpdateRejected, match="now has rows"):
        update(req, result, {"count": 2, "columns": [{"label": "Value"}], "rows": [{"label": "A", "cells": [{"value": 1}]}]})


@pytest.mark.parametrize("fault", ["missing_declarations", "declarations_not_an_object", "missing_omitted_declarations"])
def test_old_frozen_validation_semantics_are_explicitly_rejected(authored_result: Any, fault: str) -> None:
    req, result = authored_result({"text": "Before"}, '<ui-text value="{$/text}" />')
    before = result.artifact.model_dump(mode="json")
    validation = result.projection_plan["validation"]
    if fault == "missing_declarations":
        result.projection_plan.pop("validation")
    elif fault == "declarations_not_an_object":
        result.projection_plan["validation"] = ["ZZQX"]
    else:
        validation.pop("omitted_blocks")
    with pytest.raises(DataUpdateRejected, match="generate it again") as caught:
        update(req, result, {"text": "After"})
    assert caught.value.code == "regenerate_required" and caught.value.path == ""
    assert result.artifact.model_dump(mode="json") == before


@pytest.mark.parametrize("bad_index", [0, 1])
@pytest.mark.parametrize("prefix", ["", "/root"])
def test_multiple_same_tag_input_fields_keep_the_exact_invalid_source(authored_result: Any, bad_index: int, prefix: str) -> None:
    data = {"name": "Ada", "city": "Paris"}
    markup = '<ui-input field-id="name" label="Name" value="{$/name}" /><ui-input field-id="city" label="City" value="{$/city}" />'
    req, result = authored_result({"root": data} if prefix else data, markup.replace("{$/", "{$" + prefix + "/"))
    field = ("name", "city")[bad_index]
    changed = {**data, field: None}
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, {"root": changed} if prefix else changed)
    assert caught.value.code == "invalid_prop" and caught.value.path == prefix + "/" + field
    assert "string or number" in str(caught.value)


@pytest.mark.parametrize("duplicate", [False, True])
def test_unlocatable_tool_source_errors_name_only_the_selected_declaration(duplicate: bool) -> None:
    req = request([{"tool": "sales", "result": {"revenue": 1}}])
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    changed = ([{"tool": "sales", "result": {"revenue": 2}}, {"tool": "sales", "result": {"revenue": 3}}]
               if duplicate else [{"tool": "ZZQX-unselected", "result": {"secret": "ZZQX-private"}}])
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, changed)
    assert caught.value.code == "invalid_tool_source" and caught.value.path == ""
    assert "/sales/result/revenue" in str(caught.value)
    assert "ZZQX" not in str(caught.value)


@pytest.mark.parametrize(("markup", "data", "changed"), [
    ('<ui-image source="{$/img}" alt="{$/alt}" />', {"img": "https://example.test/image.png", "alt": "Current image"}, {"img": "https://example.test/next.png", "alt": "Updated image"}),
    ('<ui-icon name="star" label="{$/title}" />', {"title": "Current icon"}, {"title": "Updated icon"}),
    ('<ui-chart kind="bar" source="{$/rows}" title="{$/title}" />', {"title": "Current chart", "rows": [{"label": "A", "value": 1}, {"label": "B", "value": 2}]}, {"title": "Updated chart", "rows": [{"label": "A", "value": 2}, {"label": "B", "value": 3}]}),
])
def test_shared_accessibility_bindings_compile_and_refresh_in_actual_atlas_artifacts(authored_result: Any, markup: str, data: Any, changed: Any) -> None:
    req, result = authored_result(data, markup)
    before = result.artifact.model_dump(mode="json")
    current = result.artifact.messages[0]["createSurface"]["dataModel"]["data"]
    assert any(isinstance(value, str) and value.startswith("Current") for value in current.values())
    updated = update(req, result, changed).messages[0]["updateDataModel"]["value"]
    assert any(isinstance(value, str) and value.startswith("Updated") for value in updated.values())
    assert result.artifact.model_dump(mode="json") == before


def test_named_tool_series_labels_generate_and_relocate_during_refresh(authored_result: Any) -> None:
    raw = [{"tool": "trend", "result": {"rows": [{"label": "A", "value": 1}, {"label": "B", "value": 2}], "names": ["Revenue"]}},
           {"tool": "other", "result": {"secret": "ZZQX-unread"}}]
    req, result = authored_result(raw,
        '<ui-chart kind="bar" source="{$/trend/result/rows}" series-paths="value" series-labels="{$/trend/result/names}" />')
    create = result.artifact.messages[0]["createSurface"]
    chart = next(component for component in create["components"] if component["component"] == "InsightChart_BarChart")
    assert resolve_json_pointer(create["dataModel"], chart["seriesLabels"]["path"]) == ["Revenue"]
    changed = [raw[1], {"tool": "trend", "result": {"rows": [{"label": "A", "value": 3}, {"label": "B", "value": 4}], "names": ["Updated revenue"]}}]
    runtime = update(req, result, changed).messages[0]["updateDataModel"]["value"]
    assert ["Updated revenue"] in runtime.values()
    assert "ZZQX" not in str(runtime) and "ZZQX" not in result.artifact.model_dump_json()


def test_declared_data_path_that_looks_like_a_node_location_is_not_cleared(authored_result: Any) -> None:
    req, result = authored_result({"root": {"ui-input": "Ada"}},
        '<ui-input field-id="name" label="Name" value="{$/root/ui-input}" />')
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, {"root": {"ui-input": None}})
    assert caught.value.code == "invalid_prop" and caught.value.path == "/root/ui-input"


def test_omitted_declarations_store_only_source_bindings(authored_result: Any) -> None:
    req, result = authored_result({"count": 1, "rows": []},
        '<ui-stat label="Count" value="{$/count}" /><ui-comparison rows="{$/rows}" columns="ZZQX-unselected-literal" />')
    omitted = result.projection_plan["validation"]["omitted_blocks"]
    assert omitted[0]["node"]["attributes"] == {"rows": "{$/rows}"}
    assert "ZZQX" not in str(result.projection_plan)
    assert update(req, result, {"count": 2, "rows": []}).messages[0]["updateDataModel"]["value"] == {"v0": 2}


@pytest.mark.parametrize("named_tools", [False, True])
def test_shared_deep_row_capacity_error_uses_the_most_specific_original_source(authored_result: Any, named_tools: bool) -> None:
    deep = "/branch" * 26 + "/rows"
    def data(count: int) -> Any:
        content: dict[str, Any] = {"rows": [{"label": str(i), "value": i + 1} for i in range(count)]}
        for _ in range(26):
            content = {"branch": content}
        value = {"items": [{"id": "a", "title": "A", **content}]}
        return [{"tool": "sales", "result": value}] if named_tools else value
    prefix = "/sales/result" if named_tools else ""
    req, result = authored_result(data(2), '<ui-result-list source="{$' + prefix + '/items}"/><ui-chart kind="bar" source="{$' + prefix + '/items/0' + deep + '}"/>')
    before = result.artifact.model_dump(mode="json")
    update(req, result, data(16))
    with pytest.raises(DataUpdateRejected) as error:
        update(req, result, data(20))
    assert error.value.code == "data_update_rejected"
    assert error.value.path == ("/0/result" if named_tools else "") + "/items/0" + deep
    assert "at most 16" in str(error.value)
    assert "__lp" not in error.value.path
    assert result.artifact.model_dump(mode="json") == before


def _break_plan(plan: dict[str, Any], fault: str) -> Any:
    if fault == "plan_version_99":
        plan["version"] = 99
    elif fault == "plan_without_version":
        plan.pop("version")
    elif fault == "plan_without_entries":
        plan.pop("entries")
    elif fault == "entry_without_kind":
        plan["entries"][0].pop("kind")
    elif fault == "entry_not_an_object":
        plan["entries"][0] = "ZZQX"
    elif fault == "plan_without_actions":
        plan.pop("actions")
    elif fault == "empty_plan":
        return {}
    elif fault == "plan_not_an_object":
        return ["ZZQX"]
    elif fault == "omitted_block_without_binding_braces":
        plan["validation"]["omitted_blocks"] = [{"node": {"tag": "ui-chart", "attributes": {"source": "rows"}, "children": []},
                                                 "empty_attribute": "source"}]
    elif fault == "icon_names_not_a_list":
        plan["validation"]["allowed_icon_names"] = 3
    return plan


@pytest.mark.parametrize("fault", ["plan_version_99", "plan_without_version", "plan_without_entries", "entry_without_kind",
                                   "entry_not_an_object", "plan_without_actions", "empty_plan", "plan_not_an_object",
                                   "omitted_block_without_binding_braces", "icon_names_not_a_list"])
def test_an_unreadable_stored_plan_asks_for_a_new_generation(authored_result: Any, fault: str) -> None:
    """Old or damaged stored plans are the store's problem: 422 that says generate again, never 500."""
    req, result = authored_result({"count": 1, "rows": [{"label": "A", "v": 1}, {"label": "B", "v": 2}]},
        '<ui-stat label="Count" value="{$/count}" /><ui-chart kind="bar" source="{$/rows}" series-paths="v" />')
    artifact = result.artifact
    plan = _break_plan(deepcopy(result.projection_plan), fault)
    with pytest.raises(DataUpdateRejected) as caught:
        compile_data_update(req, {"count": 2, "rows": [{"label": "A", "v": 3}, {"label": "B", "v": 4}]},
            projection_plan=plan, surface_messages=artifact.messages, surface_id=artifact.surface_id,
            run_id=artifact.run_id, update_id="update.test", revision=1, source=artifact.source,
            catalog_id=artifact.catalog.id, catalog_version=artifact.catalog.version)
    assert (caught.value.code, caught.value.path) == ("regenerate_required", "")
    assert "generate it again" in str(caught.value)
    assert "ZZQX" not in str(caught.value)


_PREFS_ACTION = {"name": "prefs.save", "label": "Save", "risk": "low", "loading_behavior": "component", "invokes_model": False,
                 "payload_schema": {"type": "object", "properties": {"choice": {"type": "string"}}, "required": ["choice"],
                                    "additionalProperties": False},
                 "payload_bindings": {"choice": {"source": "data", "path": "/prefs/result/choice"}}}


@pytest.mark.parametrize(("change", "code", "path"), [
    (lambda prefs: prefs.update(choice="ZZQX-choice"), "invalid_prop", "/0/result/choice"),
    (lambda prefs: prefs.update(opts=[]), "invalid_prop", "/0/result/opts"),
    # The projection reads option values as row IDs and refuses the repeat first.
    (lambda prefs: prefs["opts"].append({"value": "x", "label": "Again"}), "invalid_item_id", "/0/result/opts/2/value"),
    (lambda prefs: prefs["opts"][1].update(note="ZZQX-note"), "invalid_prop", "/0/result/opts/1"),
])
def test_refresh_names_the_submitted_index_of_a_refused_choice_in_a_reordered_tool_array(
        authored_result: Any, change: Any, code: str, path: str) -> None:
    raw = [{"tool": "other", "result": {"x": 1, "unused": "ZZQX-unused"}},
           {"tool": "prefs", "result": {"choice": "x", "opts": [{"value": "x", "label": "X"}, {"value": "y", "label": "Y"}]}}]
    req, result = authored_result(raw,
        '<ui-form action="prefs.save" submit-label="Save"><ui-select field-id="choice" value="{$/prefs/result/choice}" '
        'label="Pick" options="{$/prefs/result/opts}" /></ui-form>',
        actions={"allowed": [_PREFS_ACTION], "required": ["prefs.save"]})
    changed = [deepcopy(raw[1]), deepcopy(raw[0])]
    change(changed[0]["result"])
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, changed)
    assert (caught.value.code, caught.value.path) == (code, path)
    assert "{$" not in str(caught.value) and "ZZQX" not in str(caught.value)


@pytest.mark.parametrize(("markup", "data", "changed", "code", "path"), [
    ('<ui-timeline source="{$/report/steps}" />', {"report": {"steps": [{"title": "A", "state": "done"}, {"title": "B", "state": "current"}]}},
     {"report": {"steps": [{"title": "A", "state": "done"}, {"title": "B", "state": "ZZQX-state"}]}}, "invalid_items", "/report/steps/1/state"),
    ('<ui-result-list source="{$/items}" id-path="id" title-path="title" icon-path="icon" />',
     {"items": [{"id": "a", "title": "A", "icon": "search"}]}, {"items": [{"id": "a", "title": "A", "icon": None}]},
     "component_value_invalid", "/items/0/icon"),
    ('<ui-image source="{$/url}" alt="Product" />', {"url": "https://example.test/a.png"}, {"url": ""}, "unsafe_resource", "/url"),
    ('<ui-checkbox-group field-id="tags" label="Tags" value="{$/tags}" options="{$/opts}" />',
     {"tags": ["a"], "opts": [{"value": "a", "label": "A"}]}, {"tags": ["a"], "opts": []}, "invalid_prop", "/opts"),
])
def test_refresh_component_rules_name_the_exact_source_without_binding_syntax(
        authored_result: Any, markup: str, data: Any, changed: Any, code: str, path: str) -> None:
    req, result = authored_result(data, markup)
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, changed)
    assert (caught.value.code, caught.value.path) == (code, path)
    assert "{$" not in str(caught.value) and "ZZQX" not in str(caught.value)


@pytest.mark.parametrize("code", ["invalid_prop", "invalid_item_id", "item_limit"])
def test_a_rule_located_only_at_a_markup_node_keeps_its_own_message_and_no_path(
        authored_result: Any, monkeypatch: pytest.MonkeyPatch, code: str) -> None:
    """No binding declaration is appended: the message stays the rule, and `/root/<tag>` is not data.

    The stored tree uses the current plan version, so a rule-level refusal is attributed to
    the replacement data: every code is passed on, not only a known list of them.
    """
    from littlepress_generation.lpml import AuthoringCompileError
    from littlepress_generation.widget import data_updates
    data = {"choice": "a", "options": [{"value": "a", "label": "A"}]}
    req, result = authored_result(data, '<ui-select field-id="choice" value="{$/choice}" options="{$/options}" label="Choice" />')

    def refuse(*args: Any, **kwargs: Any) -> None:
        raise AuthoringCompileError(code, "/root/ui-select", "A rule with no data location.")
    monkeypatch.setattr(data_updates, "_compile_components", refuse)
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, data)
    assert (caught.value.code, caught.value.path, str(caught.value)) == (code, "", "A rule with no data location.")


def test_a_blank_list_item_id_is_refused_at_its_place_like_an_empty_one(authored_result: Any) -> None:
    """Whitespace is no identity: the projection reads ids the way the compiler does."""
    req, result = authored_result({"items": [{"id": "a", "name": "A"}, {"id": "b", "name": "B"}]},
        '<ui-result-list source="{$/items}" id-path="id" title-path="name" />')
    for blank in ("", "   ", "\t\n"):
        with pytest.raises(DataUpdateRejected) as caught:
            update(req, result, {"items": [{"id": blank, "name": "A"}, {"id": "b", "name": "B"}]})
        assert (caught.value.code, caught.value.path) == ("invalid_item_id", "/items/0/id")


@pytest.mark.parametrize("row", [
    '<ui-text value="{$./name}" /><ui-button label="Open" action="order.open" />',
    '<ui-text value="{$./code}" /><ui-button label="Open" action="order.open" />',
    '<ui-text value="{$./name}" /><ui-button label="{$./code}" action="order.open" />',
], ids=["sent only", "sent and shown", "sent and on the button"])
def test_a_refresh_names_the_row_that_lost_what_its_button_sends(authored_result: Any, row: str) -> None:
    """A row may be drawn without a text it shows, but its button cannot be sent without the field."""
    action = {"name": "order.open", "label": "Open", "risk": "low", "loading_behavior": "component", "invokes_model": False,
              "payload_schema": {"type": "object", "properties": {"code": {"type": "string"}}, "additionalProperties": False},
              "payload_bindings": {"code": {"source": "item", "path": "/code"}}}
    first = {"id": "a", "name": "A", "code": "x"}
    req, result = authored_result({"orders": [first, {"id": "b", "name": "B", "code": "y"}]},
        f'<ui-list source="{{$/orders}}"><ui-column>{row}</ui-column></ui-list>',
        actions={"allowed": [action], "required": ["order.open"]})
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, {"orders": [first, {"id": "b", "name": "B"}]})
    assert (caught.value.code, caught.value.path) == ("missing_binding", "/orders/1/code")


@pytest.mark.parametrize("fault", ["missing_tag", "icon_names_not_names"])
def test_a_declaration_that_does_not_parse_asks_for_a_new_generation(authored_result: Any, fault: str) -> None:
    """Even from this same compiler code, a declaration this version cannot read is not the data's fault."""
    req, result = authored_result({"count": 1, "rows": [{"label": "A", "v": 1}, {"id": "b", "label": "B", "v": 2}]},
        '<ui-stat label="Count" value="{$/count}" /><ui-chart kind="bar" source="{$/rows}" series-paths="v" />')
    if fault == "missing_tag":
        result.projection_plan["validation"]["root"].pop("tag")
    else:
        result.projection_plan["validation"]["allowed_icon_names"] = [3]
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, {"count": 2, "rows": [{"label": "A", "v": 3}, {"label": "B", "v": 4}]})
    assert (caught.value.code, caught.value.path) == ("regenerate_required", "")


def test_an_omitted_block_inside_a_row_stays_omitted_when_its_list_shrinks(authored_result: Any) -> None:
    """The block read a row the card draws; with the row gone, the block is as empty as it was."""
    rows: list[dict[str, Any]] = [{"id": "a", "name": "A", "history": []}, {"id": "b", "name": "B", "history": []}]
    data = {"n": 1, "metrics": rows}
    req, result = authored_result(data, '<ui-stat label="N" value="{$/n}" />'
        '<ui-result-list source="{$/metrics}" id-path="id" title-path="name" />'
        '<ui-chart kind="bar" source="{$/metrics/1/history}" series-paths="v" />')
    assert result.projection_plan["validation"]["omitted_blocks"]
    for metrics in ([], rows[:1]):
        assert update(req, result, {"n": 2, "metrics": metrics}).messages
    with pytest.raises(DataUpdateRejected) as caught:
        update(req, result, {"n": 2, "metrics": [rows[0], {"id": "b", "name": "B"}]})
    assert (caught.value.code, caught.value.path) == ("missing_binding", "/metrics/1/history")




def _refresh_fixture(name: str) -> tuple[dict[str, Any], GenerateRequest]:
    import json
    from pathlib import Path

    path = Path(__file__).parent / "fixtures/refresh" / name
    payload = json.loads(path.read_text(encoding="utf-8"))
    return payload, GenerateRequest.model_validate(payload["request"])


def _update_fixture(payload: dict[str, Any], req: GenerateRequest, plan: dict[str, Any]) -> Any:
    source = payload["source"]
    catalog = payload["catalog"]
    return compile_data_update(
        req,
        payload["replacement_data"],
        projection_plan=plan,
        surface_messages=payload["surface_messages"],
        surface_id=payload["surface_id"],
        run_id=payload["run_id"],
        update_id="update.compatibility",
        revision=1,
        source=ArtifactSource.model_validate(source),
        catalog_id=catalog["id"],
        catalog_version=catalog["version"],
    )


def test_saved_v1_plan_refreshes_without_regeneration() -> None:
    payload, req = _refresh_fixture("baseline-v1.json")
    refreshed = _update_fixture(payload, req, payload["projection_plan"])
    assert refreshed.messages[0]["updateDataModel"]["value"] == {"v0": 140, "v1": "After"}


@pytest.mark.parametrize("stage", ["refresh_widget_data", "_compile_components"])
def test_a_server_bug_during_refresh_is_not_a_reason_to_generate_again(
        authored_result: Any, monkeypatch: pytest.MonkeyPatch, stage: str) -> None:
    """The plan is this release's, so an unexplained failure is ours: not retryable, nothing echoed."""
    from littlepress_generation import DataUpdateFailed
    from littlepress_generation.widget import data_updates
    req, result = authored_result({"n": 1}, '<ui-stat label="N" value="{$/n}" />')

    def crash(*args: Any, **kwargs: Any) -> None:
        raise KeyError("ZZQX-request-material")
    monkeypatch.setattr(data_updates, stage, crash)
    with pytest.raises(DataUpdateFailed) as caught:
        update(req, result, {"n": 2})
    assert "ZZQX" not in str(caught.value)
    assert isinstance(caught.value.__cause__, KeyError)
