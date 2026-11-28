"""Exercise the actual Core boundary for aligned materials and private projection state."""
from __future__ import annotations

import asyncio
import json
from typing import Any
import pytest
from pydantic import SecretStr

from littlepress_foundation.contracts import GenerateRequest
from littlepress_generation import offline_surface_generator
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget import workflow
from littlepress_generation.widget.compiler import compile_widget, widget_surface_id
from littlepress_generation.widget.models import WidgetSurfaceRequest
from littlepress_generation.widget.foundation_adapter import create_widget_artifact_result


def public_request(**materials: Any) -> GenerateRequest:
    return GenerateRequest.model_validate({
        "contract_version": "1.0", "request_id": "input.test", "question": "Which channel needs review?",
        "locale": "en", "footprint": "medium", "state": "success",
        "chrome": {"frame": "card", "section_dividers": "subtle", "item_dividers": "inset"},
        "actions": {"allowed": [], "required": []},
        "render_target": {"protocol": "a2ui", "protocol_version": "1.0", "capabilities": [],
            "catalog": {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0"}},
        **materials,
    })


@pytest.mark.parametrize("answer", [None, "Revenue may rise, but profit is not yet explained.", "Initial analysis may be incomplete."])
def test_all_materials_reach_one_authoring_call(monkeypatch: pytest.MonkeyPatch, answer: str | None) -> None:
    calls: list[dict[str, Any]] = []
    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            calls.append(json.loads(user.split("\n\n", 1)[1]))
            assert "normalized_data" in developer
            return ProviderTextResult(text='<ui-surface><ui-text value="Evidence is incomplete." /><ui-stat label="Revenue" value="{$/sales/result/revenue}" /></ui-surface>',
                run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")))
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: Client())
    data = {"sales": {"arguments": {"date": "2026-10-11"}, "result": {"revenue": 120, "secret": "ZZQX-private"}}}
    req = public_request(answer=answer, data=data, instructions="Retain uncertainty; focus on one channel.")
    result = create_widget_artifact_result(req, InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'))
    assert len(calls) == 1
    for name in ("question", "answer", "data", "instructions"):
        assert calls[0][name] == getattr(req, name)
    assert "ZZQX-private" not in result.artifact.model_dump_json()
    assert "_projection_plan" not in result.artifact.model_dump_json()


def test_answer_only_can_present_a_registered_empty_payload_action() -> None:
    action = {"name": "review.open", "label": "Review", "risk": "low", "loading_behavior": "component", "invokes_model": False,
              "payload_schema": {"type": "object", "properties": {}, "additionalProperties": False}, "payload_bindings": {}}
    req = public_request(answer="Search may be worth reviewing. Profit is not yet explained.",
                         actions={"allowed": [action], "required": ["review.open"]})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    created = result.artifact.messages[0]["createSurface"]
    assert created["dataModel"]["data"] == {}
    assert any(item.get("text", "").startswith("Search may") for item in created["components"] if isinstance(item.get("text"), str))
    assert any(item.get("tapAction", {}).get("event", {}).get("name") == "review.open" for item in created["components"])


def test_private_plan_callback_is_separate_from_every_streamed_event() -> None:
    private: list[Any] = []
    req = public_request(data={"items": [{"id": "a", "title": "Search", "meta": "Revenue 120", "secret": "ZZQX-private"}]})
    async def collect() -> list[Any]:
        return [event async for event in offline_surface_generator(projection_sink=private.append).generate(req, stream_sections=True)]
    events = asyncio.run(collect())
    assert events[-1].event == "completed"
    assert len(private) == 1 and private[0].plan
    wire = json.dumps([event.model_dump(mode="json") for event in events])
    assert "ZZQX-private" not in wire
    assert "projection_plan" not in wire
    assert "sources" not in wire


def test_large_deep_input_projects_to_small_shallow_runtime() -> None:
    data: dict[str, Any] = {"revenue": 120}
    pointer = "/revenue"
    for _ in range(50):
        data = {"nested": data}
        pointer = "/nested" + pointer
    data["unused"] = "ZZQX" * 20_000
    req = WidgetSurfaceRequest(answer="Compiler policy test.", question="Show revenue", data=data)
    bundle = compile_widget(req, '<ui-surface><ui-stat label="Revenue" value="{$' + pointer + '}" /></ui-surface>', "test")
    assert bundle["messages"][0]["createSurface"]["dataModel"]["data"] == {"v0": 120}
    assert len(json.dumps(bundle["messages"])) < 65_536


@pytest.mark.parametrize("key,value", [("answer", "Updated conclusion"), ("instructions", "Show fewer details"), ("locale", "zh-CN")])
def test_surface_identity_includes_every_new_material(key: str, value: str) -> None:
    req = WidgetSurfaceRequest(answer="Compiler policy test.", question="Show revenue", data={"revenue": 120})
    changed = req.model_copy(update={key: value})
    assert widget_surface_id(req) != widget_surface_id(changed)


def test_numeric_tool_index_is_refused_before_projection() -> None:
    req = WidgetSurfaceRequest(answer="Compiler policy test.", question="Show revenue", data=[{"tool": "sales", "result": {"revenue": 120}}])
    with pytest.raises(ValueError, match="name"):
        compile_widget(req, '<ui-surface><ui-stat label="Revenue" value="{$/0/result/revenue}" /></ui-surface>', "test")


@pytest.mark.parametrize("answer", ["Revenue increased. Figures exclude refunds.", "收入上涨。统计口径仅包含直营门店。"])
def test_offline_keeps_qualifications_without_keyword_guessing(answer: str) -> None:
    result = create_widget_artifact_result(public_request(answer=answer), InferenceSettings.model_construct())
    components = result.artifact.messages[0]["createSurface"]["components"]
    assert any(component.get("text") == answer for component in components)


def test_unused_title_does_not_leak_through_surface_metadata(monkeypatch: pytest.MonkeyPatch) -> None:
    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            return ProviderTextResult(text='<ui-surface><ui-text value="Shown conclusion" /></ui-surface>',
                run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")))
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: Client())
    result = create_widget_artifact_result(public_request(data={"title": "ZZQX-unused-title", "secret": "ZZQX-secret"}),
                                          InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'))
    assert "ZZQX" not in result.artifact.model_dump_json()



@pytest.mark.parametrize("custom", [True, False])
def test_custom_limits_never_skip_widget_projection(custom: bool) -> None:
    from dataclasses import replace
    from littlepress_generation.widget.compiler import WidgetCompileLimits, WIDGET_COMPILE_LIMITS
    limits = WidgetCompileLimits() if custom else replace(WIDGET_COMPILE_LIMITS)
    req = WidgetSurfaceRequest(question="Show revenue", data={"revenue": 120, "secret": "ZZQX-unused"})
    bundle = compile_widget(req, '<ui-surface><ui-stat label="Revenue" value="{$/revenue}" /></ui-surface>',
                            "test", limits=limits)
    assert "ZZQX-unused" not in json.dumps(bundle["messages"])
    assert bundle["messages"][0]["createSurface"]["dataModel"]["data"] == {"v0": 120}


@pytest.mark.parametrize("value", ["72%", "USD 100", "Not available"])
def test_widget_kpi_requires_json_even_when_literal_is_formatted(value: str) -> None:
    req = WidgetSurfaceRequest(question="Show status", answer="A narrative conclusion.")
    markup = f'<ui-surface><ui-stat label="Status" value="{value}" /></ui-surface>'
    with pytest.raises(ValueError, match="must bind a JSON leaf"):
        compile_widget(req, markup, "test")
    from littlepress_generation.lpml import WidgetLpmlFrontend
    from littlepress_generation.widget.streaming import compile_partial_widget
    with pytest.raises(ValueError, match="must bind a JSON leaf"):
        compile_partial_widget(req, WidgetLpmlFrontend().parse(markup), "test", None)
    # Report's existing authoring semantics do not use Widget projection.
    compile_widget(req, markup, "test", project_data=False)


def test_action_can_read_a_deep_source_pointer_longer_than_500_characters() -> None:
    data: Any = {"id": "selected"}
    pointer = "/id"
    for _ in range(65):
        data = {"business_record": data}
        pointer = "/business_record" + pointer
    assert len(pointer) > 500
    action = {"name": "review.open", "label": "Review", "risk": "low", "loading_behavior": "component", "invokes_model": False,
        "payload_schema": {"type": "object", "properties": {"id": {"type": "string"}}, "required": ["id"], "additionalProperties": False},
        "payload_bindings": {"id": {"source": "data", "path": pointer}}}
    req = public_request(data=data, actions={"allowed": [action], "required": ["review.open"]})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    created = result.artifact.messages[0]["createSurface"]
    button = next(component for component in created["components"] if component.get("tapAction"))
    assert '"/data/v' in json.dumps(button["tapAction"])
    assert "selected" in created["dataModel"]["data"].values()


@pytest.mark.parametrize("data", [
    {"channels": [{"name": "A", "revenue": 1}]},
    {"items": [{"sku": "Product A", "quantity": 1}]},
    {"rows": [{"name": "A", "revenue": 1}]},
    {"fields": [{"name": "A", "revenue": 1}]},
    {"header": {"name": "A", "revenue": 1}},
    {"progress": {"amount": 1}},
    {"status": {"code": "Open", "revenue": 1}},
])
def test_offline_handles_ordinary_json_without_assuming_preset_shapes(data: Any) -> None:
    result = create_widget_artifact_result(public_request(data=data), InferenceSettings.model_construct())
    runtime = result.artifact.messages[0]["createSurface"]["dataModel"]["data"]
    assert runtime
    assert 1 in runtime.values()
    assert result.projection_plan is not None
    selected = [entry["source"] for entry in result.projection_plan["entries"] if runtime[entry["runtime"]] == 1]
    from littlepress_generation.lpml import resolve_json_pointer
    assert selected and all(resolve_json_pointer(data, path) == 1 for path in selected)


def test_question_does_not_leak_through_identifier_or_unshown_metadata_title() -> None:
    req = public_request(question="ZZQX_PRIVATE_QUESTION", data={"total": 1})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    assert "zzqx" not in result.artifact.surface_id.lower()
    assert "ZZQX" not in result.artifact.model_dump_json()


def test_offline_form_keeps_existing_answer() -> None:
    from widget_scenarios import list_widget_scenarios
    scenario = next(item for item in list_widget_scenarios() if item.id == "profile-form-handoff")
    req = scenario.request.model_copy(update={"answer": "The profile is provisional. Please confirm your name."})
    output = workflow.create_widget_surface(req, settings=InferenceSettings.model_construct())
    assert output.validation_report.status == "pass"
    assert any(item.get("text") == req.answer for item in output.a2ui["messages"][0]["createSurface"]["components"])


@pytest.mark.parametrize(("answer", "code"), [("A literal {$ marker.", "unsupported_literal")])
def test_offline_reports_answer_limits_without_truncating_or_changing_text(answer: str, code: str) -> None:
    from littlepress_generation.lpml import AuthoringCompileError
    req = public_request(answer=answer)
    with pytest.raises(AuthoringCompileError) as error:
        create_widget_artifact_result(req, InferenceSettings.model_construct())
    assert error.value.code == code
    assert error.value.path == "/answer"
    assert req.answer == answer


def test_offline_json_key_with_binding_marker_is_still_a_real_json_pointer() -> None:
    req = public_request(data={"{$sales}": 120})
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    assert result.artifact.messages[0]["createSurface"]["dataModel"]["data"] == {"v0": 120}
    assert result.projection_plan is not None
    assert result.projection_plan["entries"][0]["source"] == "/{$sales}"


def test_icon_matching_keeps_array_material_context_with_existing_atlas_request_type() -> None:
    data = [{"tool": "restaurants", "result": {"cuisine": "Korean", "available": True}}]
    req = WidgetSurfaceRequest(question="Find dinner", data=data)
    assert workflow._icon_request_for_surface(req).tool_result == {"data": data}


def test_compilation_failure_after_repair_retains_host_error_details(monkeypatch: pytest.MonkeyPatch) -> None:
    from littlepress_generation import CommercialSurfaceGenerator
    from littlepress_generation.widget import generator as generator_module
    class Client:
        def generate_text(self, developer: str, user: str) -> ProviderTextResult:
            return ProviderTextResult(text='<ui-surface><ui-stat label="Count" value="{$/missing}" /></ui-surface>',
                run=ProviderRunResult(usage=UsageRecord(provider="stub", model="stub")))
    monkeypatch.setattr(workflow, "build_surface_authoring_client", lambda settings: Client())
    monkeypatch.setattr(
        generator_module, "build_surface_authoring_client", lambda settings: Client()
    )
    generator = CommercialSurfaceGenerator(InferenceSettings(api_key=SecretStr('test'), base_url='https://example.invalid/v1', model='gemini-3.6-flash'))
    async def collect() -> list[Any]:
        return [event async for event in generator.generate(public_request(data={"count": 1}))]
    events = asyncio.run(collect())
    error = events[-1].error
    assert error is not None and error.details
    assert error.details[0].code == "missing_binding"
    assert error.details[0].path == "/missing"


@pytest.mark.parametrize("empty_tool", [{"tool": "ads", "error": "timeout"}, {"tool": "ads"}])
def test_offline_failed_tool_envelope_does_not_force_positional_binding(empty_tool: dict[str, Any]) -> None:
    req = public_request(data=[{"tool": "sales", "result": {"count": 1}}, empty_tool])
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    assert result.projection_plan is not None
    assert "/sales/result/count" in [entry["source"] for entry in result.projection_plan["entries"]]


def test_offline_tool_array_without_readable_payload_fails_instead_of_creating_empty_surface() -> None:
    from littlepress_generation.lpml import AuthoringCompileError
    with pytest.raises(AuthoringCompileError) as caught:
        create_widget_artifact_result(public_request(data=[{"tool": "sales", "arguments": {}}, {"tool": "ads", "arguments": {}}]),
                                      InferenceSettings.model_construct())
    assert caught.value.code == "empty_surface"


def test_offline_complete_literal_answer_uses_source_budget_instead_of_bound_data_budget() -> None:
    answer = "Revenue grew. " + "A" * 20000 + " Figures exclude refunds."
    req = public_request(answer=answer)
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    assert any(component.get("text") == answer for component in result.artifact.messages[0]["createSurface"]["components"])
    assert result.artifact.messages[0]["createSurface"]["dataModel"]["data"] == {}


@pytest.mark.parametrize("answer", ["A" * 31000, "界" * 11000, "A literal {$ marker."])
def test_offline_invalid_literal_or_source_size_fails_before_sending_partial(answer: str) -> None:
    from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request
    from littlepress_generation.widget.streaming import stream_widget_surface, WidgetPartialSurface
    req = widget_request_from_generate_request(public_request(answer=answer))
    partials: list[WidgetPartialSurface] = []
    with pytest.raises(ValueError) as caught:
        for item in stream_widget_surface(req, InferenceSettings.model_construct()):
            if isinstance(item, WidgetPartialSurface):
                partials.append(item)
    assert not partials
    if "{$" in answer:
        assert getattr(caught.value, "code", None) == "unsupported_literal"
        assert getattr(caught.value, "path", None) == "/answer"
    else:
        assert "30000" in str(caught.value) or "byte" in str(caught.value).lower()
    assert req.answer == answer


def test_offline_full_source_budget_is_checked_before_replaying_valid_early_sections() -> None:
    from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request
    from littlepress_generation.widget.streaming import stream_widget_surface, WidgetPartialSurface
    req = widget_request_from_generate_request(public_request(answer="A" * 21000,
        data={str(index) + "k" * 3000: index for index in range(3)}))
    partials: list[WidgetPartialSurface] = []
    with pytest.raises(ValueError):
        for item in stream_widget_surface(req, InferenceSettings.model_construct()):
            if isinstance(item, WidgetPartialSurface):
                partials.append(item)
    assert not partials


def test_offline_business_tool_usage_rows_keep_positional_sources() -> None:
    req = public_request(data=[{"tool": "web_search", "calls": 120}, {"tool": "web_search", "calls": 30}])
    result = create_widget_artifact_result(req, InferenceSettings.model_construct())
    runtime = result.artifact.messages[0]["createSurface"]["dataModel"]["data"]
    assert 120 in runtime.values()
    assert result.projection_plan is not None
    assert "/0/calls" in [entry["source"] for entry in result.projection_plan["entries"]]
