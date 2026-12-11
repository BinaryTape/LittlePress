"""Host components at their limits and in unusual inputs, without a model."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

import pytest

from littlepress_contracts.contracts import ArtifactSource, GenerateRequest
from littlepress_generation.lpml import AuthoringCompileError, WidgetLpmlFrontend
from littlepress_generation.lpml.streaming import iter_snapshots
from littlepress_generation.surface.validation import validate_a2ui
from littlepress_generation.widget.data_updates import DataUpdateRejected, compile_data_update
from littlepress_generation.widget.foundation_adapter import widget_request_from_generate_request
from littlepress_generation.widget.models import WidgetSurfaceRequest
from littlepress_generation.widget.streaming import compile_partial_widget

from test_widget_host_components import (
    GOOD,
    HOST,
    NAME,
    _compile,
    _compile_error,
    _generate_request,
    _host_node,
    _lpml,
    _resolve,
    _widget_request,
)

ATLAS = {"id": "https://littlepress.ai/a2ui/v1_0/atlas-catalog.json", "version": "1.0.0"}


def _request(
    declarations: list[dict[str, Any]],
    data: Any,
    actions: list[dict[str, Any]] | None = None,
) -> WidgetSurfaceRequest:
    payload = _generate_request().model_dump(mode="json", exclude_none=True)
    payload["render_target"]["catalog"] = ATLAS
    payload["render_target"]["host_components"] = declarations
    payload["data"] = data
    payload["actions"] = {"allowed": actions or [], "required": []}
    return widget_request_from_generate_request(GenerateRequest.model_validate(payload))


def _declaration(name: str, properties: dict[str, Any], **extra: Any) -> dict[str, Any]:
    return {
        "name": name,
        "version": 1,
        "summary": f"{name} summary",
        "guidance": "",
        "props_schema": {
            "type": "object",
            "additionalProperties": False,
            "properties": properties,
            "required": list(properties),
        },
        "actions": [],
        "fallback_text": f"{name} fallback",
        **extra,
    }


def _hosts(bundle: dict[str, Any]) -> list[dict[str, Any]]:
    components = bundle["messages"][0]["createSurface"]["components"]
    return [component for component in components if component["component"].startswith("host:")]


def test_eight_components_with_twelve_props_and_fifteen_attributes_each_compile() -> None:
    props = {f"p{index}": {"type": "string", "maxLength": 40} for index in range(12)}
    declarations = [_declaration(f"host:acme.c{index}", props) for index in range(8)]
    data = {f"r{index}": {f"p{prop}": f"value {index}.{prop}" for prop in range(12)} for index in range(8)}
    request = _request(declarations, data)
    nodes = "".join(
        f'<ui-host name="host:acme.c{index}" a11y-label="Card {index}" '
        + " ".join(f'p{prop}="{{$/r{index}/p{prop}}}"' for prop in range(12))
        + "/>"
        for index in range(8)
    )

    bundle = _compile(f"<ui-surface>{nodes}</ui-surface>", request)

    hosts = _hosts(bundle)
    assert [node["component"] for node in hosts] == [f"host:acme.c{index}" for index in range(8)]
    assert _resolve(bundle, hosts[7]["props"]["p11"]) == "value 7.11"
    assert validate_a2ui(bundle, host_components=request.host_components).status == "pass"


def test_a_ui_host_past_the_attribute_limit_is_refused_by_the_parser() -> None:
    attributes = GOOD + "".join(f' x{index}="1"' for index in range(10))

    code, _message = _compile_error(_lpml(HOST.format(attributes=attributes)))

    assert code == "attribute_limit"


def _chart_request(points: Any) -> WidgetSurfaceRequest:
    properties = {
        "points": {
            "type": "array",
            "minItems": 2,
            "maxItems": 4,
            "items": {
                "type": "object",
                "additionalProperties": False,
                "properties": {"t": {"type": "string"}, "v": {"type": "number"}},
                "required": ["t", "v"],
            },
        },
        "meta": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "source": {"type": "string"},
                "tags": {"type": "array", "items": {"type": "string", "maxLength": 8}},
            },
        },
    }
    data = {"k": {"points": points, "meta": {"source": "SSE", "tags": ["a", "b"]}}}
    return _request([_declaration("host:acme.kline", properties)], data)


CHART = '<ui-surface><ui-host name="host:acme.kline" points="{$/k/points}" meta="{$/k/meta}"/></ui-surface>'


def test_nested_arrays_and_objects_are_bound_whole_and_checked_inside() -> None:
    points = [{"t": "09:30", "v": 10.5}, {"t": "10:00", "v": 11.0}]
    request = _chart_request(points)
    bundle = _compile(CHART, request)
    node = _hosts(bundle)[0]

    assert _resolve(bundle, node["props"]["points"]) == points
    assert _resolve(bundle, node["props"]["meta"]) == {"source": "SSE", "tags": ["a", "b"]}
    assert validate_a2ui(bundle, host_components=request.host_components).status == "pass"

    wrong = [{"t": "09:30", "v": "10.5"}, {"t": "10:00", "v": 11.0}]
    code, message = _compile_error(CHART, _chart_request(wrong))
    assert code == "invalid_component_props" and "is not of type 'number'" in message


def test_a_refresh_below_min_items_is_refused_inside_the_array() -> None:
    points = [{"t": "09:30", "v": 10.5}, {"t": "10:00", "v": 11.0}]
    request = _chart_request(points)
    bundle = _compile(CHART, request)
    generate = GenerateRequest.model_validate(
        {
            **_generate_request().model_dump(mode="json", exclude_none=True),
            "render_target": {
                **_generate_request().model_dump(mode="json", exclude_none=True)["render_target"],
                "catalog": ATLAS,
                "host_components": [d.model_dump(mode="json") for d in request.host_components],
            },
            "data": request.data,
            "actions": {"allowed": [], "required": []},
        }
    )
    data = deepcopy(request.data)
    data["k"]["points"] = points[:1]
    messages = bundle["messages"]

    with pytest.raises(DataUpdateRejected) as caught:
        compile_data_update(
            generate,
            data,
            projection_plan=bundle["_projection_plan"],
            surface_messages=messages,
            surface_id=messages[0]["createSurface"]["surfaceId"],
            run_id="run",
            update_id="update",
            revision=1,
            source=ArtifactSource(id="test", version="1"),
            catalog_id=ATLAS["id"],
            catalog_version=ATLAS["version"],
        )

    assert (caught.value.code, caught.value.path) == ("invalid_component_props", "/k/points")


def test_pointer_escapes_in_data_keys_resolve() -> None:
    declaration = _declaration("host:acme.price", {"usd": {"type": "number"}, "odd": {"type": "string"}})
    request = _request([declaration], {"sku": {"price/usd": 9.5, "a~b": "tilde"}})
    lpml = '<ui-surface><ui-host name="host:acme.price" usd="{$/sku/price~1usd}" odd="{$/sku/a~0b}"/></ui-surface>'

    bundle = _compile(lpml, request)
    node = _hosts(bundle)[0]

    assert (_resolve(bundle, node["props"]["usd"]), _resolve(bundle, node["props"]["odd"])) == (9.5, "tilde")


def test_data_that_breaks_the_schema_is_a_compile_error_not_a_card() -> None:
    payload = _generate_request().model_dump(mode="json", exclude_none=True)
    payload["data"]["sku"]["price"] = -1
    request = widget_request_from_generate_request(GenerateRequest.model_validate(payload))

    code, message = _compile_error(_lpml(HOST.format(attributes=GOOD)), request)

    assert code == "invalid_component_props" and "minimum" in message


def test_binding_the_whole_data_to_an_object_prop_is_checked_not_crashed() -> None:
    declaration = _declaration(
        "host:acme.all",
        {"all": {"type": "object", "additionalProperties": False, "properties": {"sku": {"type": "string"}}}},
    )
    request = _request([declaration], {"sku": {"id": "x"}})

    code, _message = _compile_error('<ui-surface><ui-host name="host:acme.all" all="{$/}"/></ui-surface>', request)

    assert code == "invalid_component_props"


def test_an_item_scoped_action_cannot_sit_on_a_ui_host() -> None:
    action = {
        "name": "row.open",
        "label": "Open",
        "risk": "low",
        "loading_behavior": "component",
        "invokes_model": False,
        "payload_schema": {
            "type": "object",
            "additionalProperties": False,
            "properties": {"id": {"type": "string"}},
            "required": ["id"],
        },
        "payload_bindings": {"id": {"source": "item", "path": "/id"}},
    }
    declaration = _declaration("host:acme.row", {"title": {"type": "string"}}, actions=["row.open"])
    request = _request([declaration], {"title": "x"}, actions=[action])

    code, _message = _compile_error(
        '<ui-surface><ui-host name="host:acme.row" title="{$/title}" action="row.open"/></ui-surface>', request
    )

    assert code == "invalid_action_binding"


def test_the_same_component_twice_gets_two_nodes() -> None:
    request = _widget_request()
    bundle = _compile(f"<ui-surface>{HOST.format(attributes=GOOD)}{HOST.format(attributes=GOOD)}</ui-surface>", request)

    hosts = _hosts(bundle)
    assert len(hosts) == 2 and hosts[0]["id"] != hosts[1]["id"]
    assert validate_a2ui(bundle, host_components=request.host_components).status == "pass"


def test_entities_emoji_and_rtl_text_reach_a_literal_unchanged() -> None:
    attributes = GOOD.replace('title="{$/sku/title}"', 'title="Tea &amp; 茶 🍵 &lt;שלום&gt;"')

    node = _host_node(_compile(_lpml(HOST.format(attributes=attributes))))

    assert node["props"]["title"] == "Tea & 茶 🍵 <שלום>"


@pytest.mark.parametrize("title", ["", "x" * 80])
def test_string_literals_at_the_edges_of_the_schema(title: str) -> None:
    attributes = GOOD.replace('title="{$/sku/title}"', f'title="{title}"')

    assert _host_node(_compile(_lpml(HOST.format(attributes=attributes))))["props"]["title"] == title


def test_a_literal_past_max_length_is_refused() -> None:
    attributes = GOOD.replace('title="{$/sku/title}"', f'title="{"x" * 81}"')

    assert _compile_error(_lpml(HOST.format(attributes=attributes)))[0] == "invalid_component_props"


def test_an_uppercase_prop_attribute_is_refused_by_the_parser() -> None:
    attributes = GOOD.replace('title="', 'Title="')

    assert _compile_error(_lpml(HOST.format(attributes=attributes)))[0] == "unknown_attribute"


def test_every_streamed_snapshot_compiles_and_the_host_node_never_disappears() -> None:
    request = _widget_request()
    lpml = (
        '<ui-surface><ui-column><ui-title value="{$/sku/title}"/></ui-column>'
        f"{HOST.format(attributes=GOOD)}"
        '<ui-column><ui-text value="Ends soon."/></ui-column></ui-surface>'
    )
    frontend = WidgetLpmlFrontend()
    seen = False

    for snapshot in iter_snapshots(list(lpml)):
        bundle = compile_partial_widget(request, frontend.parse(snapshot), "test", None)
        has_host = any(node["component"] == NAME for node in _hosts(bundle))
        assert has_host or not seen, "a Host node shown by one snapshot disappeared in the next"
        seen = seen or has_host

    assert seen


@pytest.mark.parametrize(
    ("attributes", "code", "hint"),
    [
        (GOOD.replace('joined="{$/sku/joined}" ', ""), "missing_prop", "remove the <ui-host>"),
        (GOOD.replace('joined="{$/sku/joined}"', 'joined="0"'), "unbound_numeric_value", "remove the <ui-host>"),
        (GOOD.replace('title="{$/sku/title}"', 'title="{$/sku/title/zh}"'), "missing_binding", "written ~1"),
    ],
)
def test_host_errors_tell_the_repair_what_to_do(attributes: str, code: str, hint: str) -> None:
    error_code, message = _compile_error(_lpml(HOST.format(attributes=attributes)))

    assert error_code == code and hint in message


def test_a_missing_host_binding_keeps_its_data_path() -> None:
    attributes = GOOD.replace('title="{$/sku/title}"', 'title="{$/sku/title/zh}"')

    with pytest.raises(AuthoringCompileError) as caught:
        _compile(_lpml(HOST.format(attributes=attributes)))

    assert caught.value.path == "/sku/title/zh"
