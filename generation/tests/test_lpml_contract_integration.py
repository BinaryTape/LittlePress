from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_foundation.contracts import (
    ActionEvent,
    ArtifactSource,
    GenerateRequest,
    SurfaceIR,
    validate_action_event,
)
from littlepress_generation.lpml import FoundationCompileError, compile_surface_ir
from lpml_test_helpers import compile_authoring_document


FOUNDATION_ROOT = Path(__file__).resolve().parents[2] / "ui-foundation/surface"
FIXTURE_ROOT = FOUNDATION_ROOT / "contracts/fixtures"
_ONLY_LOCAL = "only local # references are supported"
_UNRESOLVABLE_REFS = {
    "missing-pointer": ({"$ref": "#/$defs/missing"}, 'reference "#/$defs/missing" cannot be resolved'),
    "remote-ref": ({"$ref": "https://schemas.example.invalid/slot.json"}, _ONLY_LOCAL),
    "metaschema-ref": ({"$ref": "https://json-schema.org/draft/2020-12/schema"}, _ONLY_LOCAL),
    "dynamic-ref": ({"$dynamicRef": "#slot"}, _ONLY_LOCAL),
}


def _load(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


@pytest.fixture
def no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    import urllib.request

    def refuse(*_: Any, **__: Any) -> None:
        raise AssertionError("a payload schema reference was fetched")

    monkeypatch.setattr(urllib.request, "urlopen", refuse)


_PAYLOAD_SCHEMA_FIXTURE = _load(FIXTURE_ROOT / "payload-schema-references.json")
_SCHEMA_CASES = _PAYLOAD_SCHEMA_FIXTURE["cases"]


def test_compiler_materializes_correlated_a2ui_artifact() -> None:
    ir = SurfaceIR.model_validate(_load(FIXTURE_ROOT / "valid/surface-ir.json"))
    artifact = compile_surface_ir(
        ir,
        request_id="req_restaurant_001",
        run_id="run_restaurant_001",
        artifact_id="artifact_restaurant_001",
        source=ArtifactSource(id="littlepress.foundation", version="0.0.1"),
    )

    assert artifact.model_dump(mode="json") == _load(FIXTURE_ROOT / "valid/surface-artifact.json")

def test_compiler_reports_structured_surface_ir_errors() -> None:
    payload = _load(FIXTURE_ROOT / "valid/surface-ir.json")
    payload["components"][0].pop("id")

    with pytest.raises(FoundationCompileError) as caught:
        compile_surface_ir(
            payload,
            request_id="req_restaurant_001",
            run_id="run_restaurant_001",
            artifact_id="artifact_restaurant_001",
            source=ArtifactSource(id="littlepress.foundation", version="0.0.1"),
        )

    assert caught.value.code == "invalid_surface_ir"
    assert caught.value.path == "<root>"
    assert "needs a non-empty id" in str(caught.value)

@pytest.mark.parametrize("case", sorted(_UNRESOLVABLE_REFS))
def test_an_unresolvable_schema_that_skipped_validation_is_refused_at_every_use(
    case: str, no_network: None
) -> None:
    """Defense in depth: typed refusals, never a referencing error and never a fetch."""
    from littlepress_generation.lpml import (
        AuthoringCompileError,
        WidgetLpmlFrontend,
        project_widget_data,
        refresh_widget_data,
    )
    from littlepress_foundation.contracts import HostActions

    payload = _load(FIXTURE_ROOT / "valid/generate-request-prepared-data.json")
    open_action = {
        "name": "open",
        "label": "Open",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
            "additionalProperties": False,
        },
        "payload_bindings": {"id": {"source": "data", "path": "/id"}},
    }
    request = GenerateRequest.model_validate(
        payload
        | {"data": {"id": "a", "t": "T"}, "actions": {"allowed": [open_action], "required": []}}
    )
    healthy = request.actions.allowed[0]
    schema = json.loads(json.dumps(healthy.payload_schema))
    schema["properties"]["id"] = _UNRESOLVABLE_REFS[case][0]
    broken = healthy.model_copy(update={"payload_schema": schema})
    request.actions.allowed[0] = broken
    lpml = '<ui-surface><ui-text value="{$/t}" /><ui-button label="Open" action="open" /></ui-surface>'

    with pytest.raises(AuthoringCompileError) as compiled:
        compile_authoring_document(WidgetLpmlFrontend().parse(lpml), request)
    assert compiled.value.code == "invalid_action_payload"
    assert str(compiled.value) == (
        "Action payload is invalid: registered action payload_schema is invalid"
    )

    button = [
        {
            "id": "root",
            "component": "lp.button",
            "label": "Open",
            "tapAction": {"event": {"name": "open", "context": {"id": {"path": "/data/id"}}}},
        }
    ]
    with pytest.raises(FoundationCompileError) as projected:
        project_widget_data({"id": "a"}, button, HostActions.model_construct(allowed=[broken], required=[]))
    assert (projected.value.code, projected.value.path, str(projected.value)) == (
        "invalid_action_payload",
        "/actions/open/payload",
        "registered action payload_schema is invalid",
    )

    plan = project_widget_data({"id": "a"}, button, HostActions(allowed=[healthy], required=[])).plan
    plan["actions"][0]["payload_schema"] = schema
    with pytest.raises(FoundationCompileError) as refreshed:
        refresh_widget_data({"id": "b"}, plan)
    assert (refreshed.value.code, refreshed.value.path) == ("unsupported_projection", "")
    assert "generate the surface again" in str(refreshed.value)

    event = ActionEvent.model_validate(
        _load(FIXTURE_ROOT / "valid/action-event.json") | {"action_name": "open", "payload": {"id": "a"}}
    )
    with pytest.raises(ValueError, match="registered action payload_schema is invalid"):
        validate_action_event(broken, event)

def test_a_loop_that_slips_past_validation_is_a_typed_refusal_at_every_use(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Backstop: a recursion error from evaluation is refused, never raised."""
    from littlepress_generation.lpml import (
        AuthoringCompileError,
        WidgetLpmlFrontend,
        project_widget_data,
    )
    from littlepress_foundation.contracts import HostActions
    from littlepress_foundation.contracts import generation

    looped = next(case for case in _SCHEMA_CASES if case["label"] == "cycle through allOf")
    payload = _load(FIXTURE_ROOT / "valid/generate-request-prepared-data.json")
    open_action = {
        "name": "open",
        "label": "Open",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "properties": {"item_id": {"type": "string"}},
            "required": ["item_id"],
            "additionalProperties": False,
        },
        "payload_bindings": {"item_id": {"source": "data", "path": "/id"}},
    }
    request = GenerateRequest.model_validate(
        payload | {"data": {"id": "a"}, "actions": {"allowed": [open_action], "required": []}}
    )
    broken = request.actions.allowed[0].model_copy(update={"payload_schema": looped["payload_schema"]})
    request.actions.allowed[0] = broken
    monkeypatch.setattr(generation, "_payload_schema_problem", lambda schema: None)
    recursed = "evaluating the registered action payload_schema recursed too deeply"

    lpml = '<ui-surface><ui-button label="Open" action="open" /></ui-surface>'
    with pytest.raises(AuthoringCompileError) as compiled:
        compile_authoring_document(WidgetLpmlFrontend().parse(lpml), request)
    assert (compiled.value.code, str(compiled.value)) == (
        "invalid_action_payload",
        f"Action payload is invalid: {recursed}",
    )
    button = [
        {
            "id": "root",
            "component": "lp.button",
            "label": "Open",
            "tapAction": {"event": {"name": "open", "context": {"item_id": {"path": "/data/id"}}}},
        }
    ]
    with pytest.raises(FoundationCompileError) as projected:
        project_widget_data({"id": "a"}, button, HostActions.model_construct(allowed=[broken], required=[]))
    assert (projected.value.code, projected.value.path, str(projected.value)) == (
        "invalid_action_payload",
        "/actions/open/payload",
        recursed,
    )
    event = ActionEvent.model_validate(
        _load(FIXTURE_ROOT / "valid/action-event.json") | {"action_name": "open", "payload": {"item_id": "a"}}
    )
    with pytest.raises(ValueError, match=recursed):
        validate_action_event(broken, event)
