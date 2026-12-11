"""Host components on the Widget pipeline: the adapter, the compiler and the A2UI gate."""

from __future__ import annotations

from copy import deepcopy
import json
from pathlib import Path
from typing import Any

import pytest
from pydantic import SecretStr, ValidationError

from littlepress_atlas import IconMatchRequest, match_icons

from littlepress_contracts.contracts import (
    HOST_COMPONENT_PROP_NAME_PATTERN,
    ArtifactSource,
    GenerateRequest,
    SurfaceIR,
)
from littlepress_generation.lpml import (
    AuthoringCompileError,
    AuthoringParseError,
    FoundationCompileError,
    WidgetLpmlFrontend,
    widget_lpml_spec,
)
from littlepress_generation.config import InferenceSettings
from littlepress_generation.harness.models import UsageRecord
from littlepress_generation.lpml.projection import refresh_widget_data
from littlepress_generation.lpml.surface import compile_surface_ir
from littlepress_generation.surface.validation import validate_a2ui
from littlepress_generation.lpml.parser import WIDGET_LPML_FORMAT
from littlepress_generation.widget.compiler import compile_widget
from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request
from littlepress_generation.providers.model_client import ProviderRunResult, ProviderTextResult
from littlepress_generation.widget.prompts import (
    HOST_COMPONENT_RULES,
    widget_developer_prompt,
    widget_user_prompt,
)
from littlepress_generation.widget.streaming import compile_partial_widget
from littlepress_generation.widget.workflow import create_widget_surface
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


# <ui-host> authoring: the LPML form the model writes.

HOST = '<ui-host name="host:acme.sku-group-buy" {attributes}/>'
GOOD = (
    'title="{$/sku/title}" price="{$/sku/price}" joined="{$/sku/joined}" target="{$/sku/target}" '
    'action="group_buy.join" a11y-label="Group buy"'
)


def _lpml(host: str, *, before: str = "") -> str:
    return f'<ui-surface>{before}<ui-title value="{{$/sku/title}}"/>{host}</ui-surface>'


def _compile(lpml: str, request: WidgetSurfaceRequest | None = None) -> dict[str, Any]:
    return compile_widget(request or _widget_request(), lpml, "test")


def _compile_error(lpml: str, request: WidgetSurfaceRequest | None = None) -> tuple[str, str]:
    with pytest.raises((AuthoringCompileError, AuthoringParseError, FoundationCompileError)) as caught:
        _compile(lpml, request)
    error = caught.value
    assert isinstance(error, (AuthoringCompileError, AuthoringParseError, FoundationCompileError))
    return error.code, str(error)


def _host_node(bundle: dict[str, Any]) -> dict[str, Any]:
    components = bundle["messages"][0]["createSurface"]["components"]
    return next(component for component in components if component["component"] == NAME)


def _resolve(bundle: dict[str, Any], binding: Any) -> Any:
    if not isinstance(binding, dict):
        return binding
    node: Any = bundle["messages"][0]["createSurface"]["dataModel"]
    for token in binding["path"].strip("/").split("/"):
        node = node[token]
    return node


def test_ui_host_compiles_to_the_declared_node_and_passes_the_gate() -> None:
    request = _widget_request()
    bundle = _compile(_lpml(HOST.format(attributes=GOOD)), request)
    node = _host_node(bundle)

    assert {prop: _resolve(bundle, value) for prop, value in node["props"].items()} == {
        "title": "Tea set",
        "price": 129.0,
        "joined": 3,
        "target": 5,
    }
    assert node["fallback"] == {"strategy": "replace_with_text", "text": FALLBACK}
    assert node["accessibility"] == {"label": "Group buy"}
    event = node["actions"]["group_buy.join"]["event"]
    assert _resolve(bundle, event["context"]["sku_id"]) == "SKU-1"
    assert event["context"]["_littlepress"]["handler"] == "host"
    assert validate_a2ui(bundle, host_components=request.host_components).status == "pass"


def test_a_ui_host_with_a_text_literal_and_no_action_compiles() -> None:
    attributes = 'title="Tea" price="{$/sku/price}" joined="{$/sku/joined}" target="{$/sku/target}"'
    bundle = _compile(_lpml(HOST.format(attributes=attributes)))
    node = _host_node(bundle)

    assert node["props"]["title"] == "Tea"
    assert _resolve(bundle, node["props"]["target"]) == 5
    assert "actions" not in node and "accessibility" not in node


def _tiered_request() -> WidgetSurfaceRequest:
    payload = _generate_request().model_dump(mode="json", exclude_none=True)
    schema = payload["render_target"]["host_components"][0]["props_schema"]
    schema["properties"]["tiers"] = {
        "type": "array",
        "maxItems": 4,
        "items": {"type": "object", "additionalProperties": False, "properties": {"size": {"type": "integer"}}},
    }
    schema["properties"]["open"] = {"type": "boolean"}
    payload["data"]["sku"]["tiers"] = [{"size": 2}, {"size": 5}]
    return widget_request_from_generate_request(GenerateRequest.model_validate(payload))


def test_an_array_prop_is_bound_whole_and_a_boolean_literal_is_read() -> None:
    request = _tiered_request()
    attributes = GOOD + ' tiers="{$/sku/tiers}" open="true"'
    bundle = _compile(_lpml(HOST.format(attributes=attributes)), request)
    node = _host_node(bundle)

    assert _resolve(bundle, node["props"]["tiers"]) == [{"size": 2}, {"size": 5}]
    assert node["props"]["open"] is True
    assert validate_a2ui(bundle, host_components=request.host_components).status == "pass"


@pytest.mark.parametrize(
    ("attributes", "code", "message"),
    [
        (GOOD.replace('target="{$/sku/target}"', 'target="5"'), "unbound_numeric_value", "must bind"),
        (GOOD.replace('price="{$/sku/price}"', 'price="cheap"'), "unbound_numeric_value", "must bind"),
        (GOOD + ' colour="red"', "unknown_attribute", "has no prop 'colour'"),
        (GOOD.replace('target="{$/sku/target}" ', ""), "missing_prop", "requires target"),
        (GOOD.replace("group_buy.join", "group_buy.leave"), "unknown_action", "group_buy.leave"),
        (GOOD.replace('title="{$/sku/title}"', 'title="{$/sku/missing}"'), "missing_binding", "is not in the data"),
        (GOOD + ' unit-price="1"', "unknown_attribute", "unit-price"),
        # The schema says title is at most 80 characters; compile_surface_ir checks it.
        (GOOD.replace('title="{$/sku/title}"', 'title="' + "x" * 81 + '"'), "invalid_component_props", "too long"),
    ],
)
def test_ui_host_mistakes_are_compile_errors(attributes: str, code: str, message: str) -> None:
    error_code, error_message = _compile_error(_lpml(HOST.format(attributes=attributes)))

    assert error_code == code
    assert message in error_message


def test_an_array_prop_cannot_be_written_as_a_literal() -> None:
    attributes = GOOD + ' tiers="2,5"'
    code, message = _compile_error(_lpml(HOST.format(attributes=attributes)), _tiered_request())

    assert (code, "{$/path} binding" in message) == ("invalid_prop_value", True)


def test_ui_host_names_only_a_declared_component() -> None:
    lpml = _lpml('<ui-host name="host:acme.other" title="x"/>')
    assert _compile_error(lpml)[0] == "unknown_component"

    payload = _widget_request().model_dump()
    payload["host_components"] = []
    without = WidgetSurfaceRequest.model_validate(payload)
    code, message = _compile_error(_lpml(HOST.format(attributes=GOOD)), without)
    assert (code, "declared: none" in message) == ("unknown_component", True)


def test_ui_host_cannot_sit_in_a_list_row() -> None:
    payload = _generate_request().model_dump(mode="json", exclude_none=True)
    payload["data"]["skus"] = [{"title": "A"}, {"title": "B"}]
    request = widget_request_from_generate_request(GenerateRequest.model_validate(payload))
    lpml = (
        '<ui-surface><ui-list source="{$/skus}"><ui-column><ui-title value="{$./title}"/>'
        f"{HOST.format(attributes=GOOD)}</ui-column></ui-list></ui-surface>"
    )
    code, message = _compile_error(lpml, request)

    assert (code, "<ui-host> cannot sit in a ui-list row" in message) == ("invalid_list_row", True)


def test_the_spec_exports_the_open_host_attributes() -> None:
    spec = widget_lpml_spec()

    assert spec["attributes"]["ui-host"] == ["a11y-label", "action", "name"]  # type: ignore[index]
    assert spec["openAttributes"] == {"ui-host": HOST_COMPONENT_PROP_NAME_PATTERN}


def test_a_streamed_partial_carries_the_host_node() -> None:
    request = _widget_request()
    document = WidgetLpmlFrontend().parse(_lpml(HOST.format(attributes=GOOD)))

    bundle = compile_partial_widget(request, document, "test", None)

    node = _host_node(bundle)
    assert node["fallback"]["text"] == FALLBACK
    assert _resolve(bundle, node["props"]["title"]) == "Tea set"


def test_a_data_refresh_updates_the_host_props() -> None:
    request = _widget_request()
    bundle = _compile(_lpml(HOST.format(attributes=GOOD)), request)
    node = _host_node(bundle)
    data = deepcopy(request.data)
    data["sku"]["price"] = 99.0
    data["sku"]["joined"] = 4

    refreshed = refresh_widget_data(data, bundle["_projection_plan"])

    price = node["props"]["price"]["path"].removeprefix("/data/")
    joined = node["props"]["joined"]["path"].removeprefix("/data/")
    assert (refreshed[price], refreshed[joined]) == (99.0, 4)


# The prompt: rules in the developer prompt, declarations in their own user prompt section.

def _icon_match(request: WidgetSurfaceRequest) -> Any:
    return match_icons(
        IconMatchRequest(
            user_message=request.question,
            intent=request.question,
            tool_name="sku.lookup",
            tool_result=request.data,
            action_names=tuple(action.name for action in request.allowed_actions),
        )
    )


def test_without_declarations_the_prompts_say_nothing_about_host_components() -> None:
    request = _widget_request().model_copy(update={"host_components": []})

    assert HOST_COMPONENT_RULES not in widget_developer_prompt(request)
    assert "Host components" not in widget_user_prompt(request, _icon_match(request))


def test_the_prompts_carry_the_rules_and_each_declaration_as_written() -> None:
    request = _widget_request()
    guidance = 'Use for "group buys" <only>.\nNever & nowhere for auctions: {$/x} stays text.'
    declaration = request.host_components[0].model_copy(update={"guidance": guidance})
    request = request.model_copy(update={"host_components": [declaration]})

    developer = widget_developer_prompt(request)
    user = widget_user_prompt(request, _icon_match(request))
    section = user.split("\n\n## Host components\n\n", 1)[1]

    assert HOST_COMPONENT_RULES in developer
    assert f"### {NAME}\nSummary: {declaration.summary}\nGuidance:\n{guidance}\nProps:\n" in section
    assert '- title (required): {"type":"string","maxLength":80}' in section
    assert section.endswith("Actions: group_buy.join")


class _ScriptedClient:
    def __init__(self, *responses: str) -> None:
        self.responses = list(responses)
        self.prompts: list[tuple[str, str]] = []

    def generate_text(self, developer_prompt: str, user_prompt: str) -> ProviderTextResult:
        self.prompts.append((developer_prompt, user_prompt))
        raw = self.responses.pop(0)
        return ProviderTextResult(
            text=raw,
            run=ProviderRunResult(
                usage=UsageRecord(provider="stub", model="test", input_tokens=1, output_tokens=1),
                raw_text=raw,
            ),
        )


def test_the_workflow_repairs_an_undeclared_host_name_and_places_the_host_node() -> None:
    request = _widget_request()
    wrong = _lpml('<ui-host name="host:acme.group-buy" title="{$/sku/title}"/>')
    right = _lpml(HOST.format(attributes=GOOD))
    client = _ScriptedClient(wrong, right)

    result = create_widget_surface(
        request,
        InferenceSettings(api_key=SecretStr("test"), base_url="https://example.invalid/v1", model="test"),
        client=client,
    )

    assert len(client.prompts) == 2
    repair = client.prompts[1][1]
    assert "\n\n## Host components\n\n" in repair and f"### {NAME}" in repair
    assert "<ui-host name='host:acme.group-buy'> is not a Host component this request declares" in repair
    assert result.validation_report.status == "pass"
    node = _host_node(result.a2ui)
    assert node["fallback"]["text"] == FALLBACK
    assert node["actions"]["group_buy.join"]["event"]["context"]["_littlepress"]["handler"] == "host"
