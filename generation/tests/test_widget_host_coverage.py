"""The less travelled Host component paths: defensive branches and the compile-only entry."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

import pytest
from pydantic import ValidationError

from littlepress_contracts.contracts import ArtifactSource
from littlepress_generation.lpml import FoundationCompileError
from littlepress_generation.lpml.surface import compile_surface_ir
from littlepress_generation.surface.validation import validate_a2ui
from littlepress_generation.widget.data_updates import DataUpdateRejected, compile_data_update
from littlepress_generation.widget.models import WidgetCompileRequest, WidgetSurfaceRequest
from littlepress_generation.widget.prompts import widget_user_prompt
from littlepress_generation.widget.workflow import compile_widget_surface

from test_widget_host_components import (
    GOOD,
    HOST,
    NAME,
    _bundle,
    _codes,
    _compile,
    _compile_error,
    _generate_request,
    _host_node,
    _icon_match,
    _lpml,
    _node,
    _widget_request,
)


def test_a_host_binding_error_other_than_a_missing_path_is_raised_as_is() -> None:
    attributes = GOOD.replace('title="{$/sku/title}"', 'title="{$./title}"')

    code, message = _compile_error(_lpml(HOST.format(attributes=attributes)))

    assert code != "missing_binding"
    assert "~1" not in message


def test_without_declarations_compile_lets_a_host_node_through_to_the_gate() -> None:
    bundle = _bundle(_node())
    create = bundle["messages"][0]["createSurface"]
    from littlepress_contracts.contracts import SurfaceIR
    from littlepress_generation.lpml.parser import WIDGET_LPML_FORMAT

    ir = SurfaceIR.model_validate(
        {
            "contract_version": "1.0",
            "surface_id": create["surfaceId"],
            "catalog": {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0"},
            "renderer_hints": create["metadata"]["extensions"]["littlepress"],
            "components": create["components"],
            "data_model": create["dataModel"],
            "authoring": WIDGET_LPML_FORMAT.model_dump(mode="json"),
        }
    )
    artifact = compile_surface_ir(
        ir, request_id="r", run_id="r", artifact_id="a", source=ArtifactSource(id="t", version="1")
    )

    assert any(component["component"] == NAME for component in artifact.messages[0]["createSurface"]["components"])
    assert "catalog_schema_error" in _codes(bundle, declared=False)


@pytest.mark.parametrize(
    "bundle",
    [
        {"catalog_id": "x"},
        {"catalog_id": "x", "messages": []},
        {"catalog_id": "x", "messages": [{"version": "v1.0", "updateDataModel": {}}]},
        {"catalog_id": "x", "messages": [{"version": "v1.0", "createSurface": {"components": "no"}}]},
    ],
)
def test_a_malformed_bundle_with_declarations_fails_like_one_without(bundle: dict[str, Any]) -> None:
    declared = validate_a2ui(bundle, host_components=_widget_request().host_components)
    plain = validate_a2ui(bundle)

    assert declared.status == plain.status == "fail"
    assert [issue.code for issue in declared.errors] == [issue.code for issue in plain.errors]


def test_a_host_action_without_context_passes_and_a_listed_binding_is_checked() -> None:
    node = _node()
    node["actions"]["group_buy.join"]["event"].pop("context")
    assert _codes(_bundle(node)) == []

    node = _node()
    node["actions"]["group_buy.join"]["event"]["context"]["ids"] = [{"path": "/data/sku/nope"}]
    assert _codes(_bundle(node)) == ["host_component_binding_error"]


def test_a_benchmark_run_marks_the_host_action_too() -> None:
    request = _widget_request().model_copy(update={"benchmark_id": "bench.7"})

    node = _host_node(_compile(_lpml(HOST.format(attributes=GOOD)), request))

    assert node["actions"]["group_buy.join"]["event"]["context"]["_littlepress"]["benchmarkId"] == "bench.7"


def test_a_declared_action_outside_allowed_actions_is_refused() -> None:
    payload = _widget_request().model_dump()
    payload["allowed_actions"] = []

    with pytest.raises(ValidationError, match="actions must be allowed: group_buy.join"):
        WidgetSurfaceRequest.model_validate(payload)


def test_an_empty_guidance_leaves_the_guidance_line_out() -> None:
    request = _widget_request()
    declaration = request.host_components[0].model_copy(update={"guidance": "  "})
    request = request.model_copy(update={"host_components": [declaration]})

    section = widget_user_prompt(request, _icon_match(request)).split("## Host components", 1)[1]

    assert "Guidance:" not in section and f"### {NAME}\nSummary: " in section


def test_the_compile_only_entry_validates_host_nodes_with_the_declarations() -> None:
    request = _widget_request()

    output = compile_widget_surface(WidgetCompileRequest(request=request, widget_lpml=_lpml(HOST.format(attributes=GOOD))))

    assert output.validation_report.status == "pass"
    assert _host_node(output.a2ui)["fallback"]["text"].startswith("Open the app")


def _refresh_parts() -> tuple[Any, dict[str, Any]]:
    generate = _generate_request()
    bundle = _compile(_lpml(HOST.format(attributes=GOOD)))
    return generate, bundle


def _refresh(generate: Any, bundle: dict[str, Any], messages: list[dict[str, Any]]) -> Any:
    return compile_data_update(
        generate,
        deepcopy(generate.data),
        projection_plan=bundle["_projection_plan"],
        surface_messages=messages,
        surface_id=messages[0]["createSurface"]["surfaceId"],
        run_id="run",
        update_id="update",
        revision=1,
        source=ArtifactSource(id="test", version="1"),
        catalog_id="https://littlepress.ai/a2ui/v1_0/atlas-catalog.json",
        catalog_version="1.0.0",
    )


def test_a_plan_without_stored_declarations_asks_for_a_new_generation() -> None:
    generate, bundle = _refresh_parts()
    bundle["_projection_plan"]["validation"].pop("host_components")

    with pytest.raises(DataUpdateRejected) as caught:
        _refresh(generate, bundle, bundle["messages"])

    assert caught.value.code == "regenerate_required"


def test_a_host_problem_outside_props_is_refused_without_a_data_path() -> None:
    generate, bundle = _refresh_parts()
    messages = deepcopy(bundle["messages"])
    node = next(c for c in messages[0]["createSurface"]["components"] if c["component"] == NAME)
    node["fallback"]["text"] = "Changed"

    with pytest.raises(DataUpdateRejected) as caught:
        _refresh(generate, bundle, messages)

    assert (caught.value.code, caught.value.path) == ("invalid_component_props", "")


def test_an_invalid_ir_is_refused_before_the_host_check() -> None:
    with pytest.raises(FoundationCompileError):
        compile_surface_ir(
            {"contract_version": "1.0"},
            request_id="r",
            run_id="r",
            artifact_id="a",
            source=ArtifactSource(id="t", version="1"),
            host_components=_widget_request().host_components,
        )
