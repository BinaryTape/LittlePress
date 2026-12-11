"""Host components on the Widget pipeline: the adapter, the compiler and the A2UI gate."""

from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from littlepress_contracts.contracts import ArtifactSource, GenerateRequest, SurfaceIR
from littlepress_generation.lpml import FoundationCompileError
from littlepress_generation.lpml.surface import compile_surface_ir
from littlepress_generation.surface.validation import validate_a2ui
from littlepress_generation.lpml.parser import WIDGET_LPML_FORMAT
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request
from littlepress_generation.widget.models import WidgetSurfaceRequest


FIXTURE = (
    Path(__file__).resolve().parents[2]
    / "ui-foundation/surface/contracts/fixtures/valid/generate-request-host-component.json"
)
NAME = "host:acme.sku-group-buy"
FALLBACK = "Open the app to join this group-buy offer."
LPML = '<ui-surface><ui-title value="{$/sku/title}"/></ui-surface>'


def _generate_request() -> GenerateRequest:
    payload = json.loads(FIXTURE.read_text("utf-8"))
    payload["render_target"]["catalog"] = {
        "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        "version": "1.0.0",
    }
    return GenerateRequest.model_validate(payload)


def _widget_request() -> WidgetSurfaceRequest:
    return widget_request_from_generate_request(_generate_request())


def _node(**changes: Any) -> dict[str, Any]:
    node: dict[str, Any] = {
        "id": "offer",
        "component": NAME,
        "props": {
            "title": {"path": "/data/sku/title"},
            "price": {"path": "/data/sku/price"},
            "joined": 3,
            "target": 5,
        },
        "actions": {
            "group_buy.join": {
                "event": {"name": "group_buy.join", "context": {"sku_id": {"path": "/data/sku/id"}}}
            }
        },
        "fallback": {"strategy": "replace_with_text", "text": FALLBACK},
    }
    node.update(changes)
    return node


def _bundle(node: dict[str, Any] | None = None) -> dict[str, Any]:
    request = _widget_request()
    bundle = deepcopy(compile_widget(request, LPML, "test"))
    if node is None:
        return bundle
    create = bundle["messages"][0]["createSurface"]
    root = next(component for component in create["components"] if component["id"] == "root")
    root["children"] = [*root["children"], node["id"]]
    create["components"].append(node)
    create["dataModel"]["data"]["sku"] = deepcopy(request.data["sku"])
    return bundle


def _codes(bundle: dict[str, Any], *, declared: bool = True) -> list[str]:
    report = validate_a2ui(
        bundle, host_components=_widget_request().host_components if declared else None
    )
    return [issue.code for issue in report.errors]


def test_the_adapter_keeps_the_declarations_and_their_capability() -> None:
    request = _widget_request()

    assert [declaration.name for declaration in request.host_components] == [NAME]
    assert "host-components-v1" in request.render_capabilities


def test_a_widget_request_refuses_declarations_without_the_capability() -> None:
    payload = _widget_request().model_dump()
    payload["render_capabilities"] = []

    with pytest.raises(ValidationError, match="host-components-v1"):
        WidgetSurfaceRequest.model_validate(payload)


def test_declarations_change_nothing_for_a_widget_without_host_nodes() -> None:
    assert _codes(_bundle()) == []


def test_a_declared_host_node_passes_the_catalog_gate() -> None:
    assert _codes(_bundle(_node())) == []


def test_without_declarations_the_catalog_gate_still_refuses_a_host_node() -> None:
    assert "catalog_schema_error" in _codes(_bundle(_node()), declared=False)


def test_an_undeclared_host_name_is_refused_even_with_declarations() -> None:
    assert "catalog_schema_error" in _codes(_bundle(_node(component="host:acme.other")))


def test_a_host_node_may_not_call_an_unknown_function_in_its_accessibility() -> None:
    node = _node(accessibility={"label": {"call": "rm_rf", "args": {}}})

    codes = _codes(_bundle(node))

    assert "host_component_function_error" in codes and "catalog_schema_error" in codes


@pytest.mark.parametrize("path", ["/data/sku/missing", "sku/id"])
def test_a_host_action_context_must_bind_a_present_absolute_path(path: str) -> None:
    node = _node()
    node["actions"]["group_buy.join"]["event"]["context"]["sku_id"] = {"path": path}

    assert _codes(_bundle(node)) == ["host_component_binding_error"]


def test_compile_surface_ir_checks_host_nodes_without_a_catalog() -> None:
    bundle = _bundle(_node(component="host:acme.other"))
    create = bundle["messages"][0]["createSurface"]
    ir = SurfaceIR.model_validate(
        {
            "contract_version": "1.0",
            "surface_id": create["surfaceId"],
            "catalog": {
                "id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
                "version": "1.0.0",
            },
            "renderer_hints": create["metadata"]["extensions"]["littlepress"],
            "components": create["components"],
            "authoring": WIDGET_LPML_FORMAT.model_dump(mode="json"),
            "data_model": create["dataModel"],
        }
    )

    with pytest.raises(FoundationCompileError) as caught:
        compile_surface_ir(
            ir,
            request_id="req",
            run_id="run",
            artifact_id="artifact",
            source=ArtifactSource(id="test", version="1"),
            host_components=_widget_request().host_components,
        )

    assert (caught.value.code, caught.value.path) == ("unknown_component", "/components/2/component")


@pytest.mark.parametrize(
    "changes",
    [
        {"props": {**_node()["props"], "price": -999}},
        {"props": {**_node()["props"], "forged": True}},
        {"fallback": {"strategy": "replace_with_text", "text": "INJECTED BY MODEL"}},
        {"actions": {"admin.delete_all": {"event": {"name": "admin.delete_all"}}}},
        {"style": {"color": "red"}},
    ],
)
def test_the_final_gate_checks_the_host_node_itself(changes: dict[str, Any]) -> None:
    assert _codes(_bundle(_node(**changes))) == ["invalid_component_props"]


def test_the_final_gate_checks_the_host_accessibility_shape() -> None:
    assert _codes(_bundle(_node(accessibility={"label": 12345, "bad_key": True})))


def test_a_context_binding_with_other_keys_is_still_a_binding() -> None:
    node = _node()
    node["actions"]["group_buy.join"]["event"]["context"]["sku_id"] = {"path": "/data/sku/missing", "x": 1}

    assert "host_component_binding_error" in _codes(_bundle(node))
