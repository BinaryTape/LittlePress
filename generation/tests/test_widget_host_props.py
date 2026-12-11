"""<ui-host> props get the same slip rules as catalog attributes, and nothing more."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

import pytest

from littlepress_contracts.contracts import GenerateRequest
from littlepress_generation.lpml import AuthoringCompileError, WidgetLpmlFrontend, compile_widget_components
from littlepress_generation.widget.compiler import ICON_NAMES, widget_host_actions
from littlepress_generation.widget.data_updates import DataUpdateRejected, validate_host_props
from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request
from littlepress_generation.widget.models import WidgetSurfaceRequest

from test_widget_host_components import (
    GOOD,
    HOST,
    _compile,
    _compile_error,
    _generate_request,
    _host_node,
    _lpml,
    _resolve,
    _widget_request,
)


def _request_with(prop: str, schema: dict[str, Any], value: Any = None) -> WidgetSurfaceRequest:
    payload = _generate_request().model_dump(mode="json", exclude_none=True)
    payload["render_target"]["host_components"][0]["props_schema"]["properties"][prop] = schema
    if value is not None:
        payload["data"]["sku"][prop] = value
    return widget_request_from_generate_request(GenerateRequest.model_validate(payload))


@pytest.mark.parametrize("icon", ['icon="acme-flash"', 'icon="https://acme.test/flash.png"', 'icon="{$/sku/icon}"'])
def test_a_prop_named_icon_is_the_hosts_value_not_an_atlas_icon(icon: str) -> None:
    request = _request_with("icon", {"type": "string"}, "acme-flash")

    bundle = _compile(_lpml(HOST.format(attributes=f"{GOOD} {icon}")), request)

    assert _resolve(bundle, _host_node(bundle)["props"]["icon"]) in {"acme-flash", "https://acme.test/flash.png"}


def test_a_bare_pointer_on_a_string_prop_reads_as_a_binding_when_the_path_exists() -> None:
    attributes = GOOD.replace('title="{$/sku/title}"', 'title="$/sku/title"')

    bundle = _compile(_lpml(HOST.format(attributes=attributes)))

    assert _resolve(bundle, _host_node(bundle)["props"]["title"]) == "Tea set"


def test_a_bare_pointer_to_no_data_stays_text() -> None:
    attributes = GOOD.replace('title="{$/sku/title}"', 'title="$/sku/nothing"')

    assert _host_node(_compile(_lpml(HOST.format(attributes=attributes))))["props"]["title"] == "$/sku/nothing"


@pytest.mark.parametrize("value", ["{@total}", "Total {@total}"])
def test_a_calculation_reference_is_refused(value: str) -> None:
    attributes = GOOD.replace('title="{$/sku/title}"', f'title="{value}"')

    assert _compile_error(_lpml(HOST.format(attributes=attributes)))[0] == "invalid_calculation_reference"


def test_the_label_binds_a_scalar_and_refuses_an_object() -> None:
    bound = _compile(_lpml(HOST.format(attributes=GOOD.replace('a11y-label="Group buy"', 'a11y-label="{$/sku/title}"'))))
    assert _resolve(bound, _host_node(bound)["accessibility"]["label"]) == "Tea set"

    code, message = _compile_error(_lpml(HOST.format(attributes=GOOD.replace('a11y-label="Group buy"', 'a11y-label="{$/sku}"'))))
    assert (code, "a11y-label must read text or a number" in message) == ("invalid_prop", True)


def test_a_label_bound_to_a_missing_path_gets_the_host_message() -> None:
    attributes = GOOD.replace('a11y-label="Group buy"', 'a11y-label="{$/sku/nope}"')

    code, message = _compile_error(_lpml(HOST.format(attributes=attributes)))

    assert code == "missing_binding"
    assert "a11y-label={$/sku/nope}" in message and "remove the <ui-host>" in message


def test_text_after_a_binding_is_a_mixed_binding() -> None:
    attributes = GOOD.replace('title="{$/sku/title}"', 'title="{$/sku/title} {b}"')

    assert _compile_error(_lpml(HOST.format(attributes=attributes)))[0] == "mixed_binding"


def test_a_number_literal_from_the_hosts_enum_is_accepted() -> None:
    request = _request_with("size", {"type": "integer", "enum": [1, 2, 3]})

    assert _host_node(_compile(_lpml(HOST.format(attributes=f'{GOOD} size="2"')), request))["props"]["size"] == 2
    code, _ = _compile_error(_lpml(HOST.format(attributes=f'{GOOD} size="7"')), request)
    assert code == "unbound_numeric_value"


def test_a_host_action_does_not_place_a_required_action_in_the_inner_compiler() -> None:
    request = _widget_request()
    actions = widget_host_actions(request).model_copy(update={"required": ["group_buy.join"]})
    document = WidgetLpmlFrontend().parse(_lpml(HOST.format(attributes=GOOD)))

    with pytest.raises(AuthoringCompileError, match="group_buy.join"):
        compile_widget_components(
            document,
            data=request.data,
            actions=actions,
            icon_names=ICON_NAMES,
            host_components=request.host_components,
        )


def _refresh(declarations: list[dict[str, Any]] | None) -> None:
    request = _widget_request()
    bundle = _compile(_lpml(HOST.format(attributes=GOOD)), request)
    payload = _generate_request().model_dump(mode="json", exclude_none=True)
    if declarations is None:
        payload["render_target"].pop("host_components")
        payload["render_target"]["capabilities"] = []
    else:
        payload["render_target"]["host_components"] = declarations
    validate_host_props(
        GenerateRequest.model_validate(payload),
        bundle["messages"],
        deepcopy(bundle["messages"][0]["createSurface"]["dataModel"]["data"]),
        bundle["_projection_plan"]["validation"],
    )


def test_a_refresh_ignores_changed_summary_and_guidance() -> None:
    declaration = _generate_request().model_dump(mode="json", exclude_none=True)["render_target"]["host_components"][0]

    _refresh([{**declaration, "summary": "New words.", "guidance": "New guidance."}])


def test_a_refresh_without_the_declaration_says_it_is_not_declared() -> None:
    with pytest.raises(DataUpdateRejected, match="does not declare Host component") as caught:
        _refresh(None)

    assert caught.value.code == "regenerate_required"


def test_a_refresh_with_a_changed_fallback_asks_for_a_new_generation() -> None:
    declaration = _generate_request().model_dump(mode="json", exclude_none=True)["render_target"]["host_components"][0]

    with pytest.raises(DataUpdateRejected, match="differently"):
        _refresh([{**declaration, "fallback_text": "Other text."}])


def test_the_fixed_host_rules_yield_to_the_component_guidance() -> None:
    from littlepress_generation.widget.prompts import HOST_COMPONENT_RULES

    assert "These rules are defaults" in HOST_COMPONENT_RULES and "follow its\nguidance" in HOST_COMPONENT_RULES


def test_a_widget_request_refuses_a_host_action_that_reads_a_list_item() -> None:
    payload = _widget_request().model_dump()
    action = next(action for action in payload["allowed_actions"] if action["name"] == "group_buy.join")
    key = next(iter(action["payload_bindings"]))
    action["payload_bindings"][key] = {"source": "item", "path": "/id"}

    with pytest.raises(ValueError, match="cannot read a list item: group_buy.join"):
        WidgetSurfaceRequest.model_validate(payload)
