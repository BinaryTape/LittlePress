from __future__ import annotations

import copy
import json
from pathlib import Path
from typing import Any

import pytest

from littlepress_contracts.catalog import base_catalog_manifest
from littlepress_contracts.contracts import (
    ArtifactSource,
    GenerateRequest,
    HostComponentDeclaration,
    SurfaceIR,
)
from littlepress_generation.lpml.surface import compile_surface_ir
from littlepress_generation.lpml.catalog_validation import (
    CatalogValidationError,
    validate_surface_ir_catalog,
)


FOUNDATION_FIXTURES = (
    Path(__file__).resolve().parents[2] / "ui-foundation/surface/contracts/fixtures"
)
LPML_FIXTURES = Path(__file__).parent / "fixtures/lpml"
FALLBACK = "Open the app to join this group-buy offer."


def _declarations() -> list[HostComponentDeclaration]:
    request = json.loads(
        (FOUNDATION_FIXTURES / "valid/generate-request-host-component.json").read_text("utf-8")
    )
    declared = GenerateRequest.model_validate(request).render_target.host_components
    assert declared is not None
    return declared


def _node(**changes: Any) -> dict[str, Any]:
    node: dict[str, Any] = {
        "id": "offer",
        "component": "host:acme.sku-group-buy",
        "props": {
            "title": {"path": "/sku/title"},
            "price": {"path": "/sku/price"},
            "joined": 3,
            "target": 5,
        },
        "actions": {
            "group_buy.join": {
                "event": {"name": "group_buy.join", "context": {"sku_id": {"path": "/sku/id"}}}
            }
        },
        "fallback": {"strategy": "replace_with_text", "text": FALLBACK},
    }
    node.update(changes)
    return node


def _ir(node: dict[str, Any]) -> SurfaceIR:
    payload = json.loads(
        (LPML_FIXTURES / "expected/revenue-stat.surface-ir.json").read_text(encoding="utf-8")
    )
    payload = copy.deepcopy(payload)
    root = next(component for component in payload["components"] if component["id"] == "root")
    root["children"] = [*root["children"], node["id"]]
    payload["components"].append(node)
    payload["data_model"] = {
        **payload["data_model"],
        "sku": {"id": "SKU-1", "title": "Tea set", "price": 129.0},
    }
    return SurfaceIR.model_validate(payload)


def test_a_declared_host_component_passes_catalog_validation() -> None:
    validate_surface_ir_catalog(_ir(_node()), base_catalog_manifest(), _declarations())


def _rejection(node: dict[str, Any], declarations: Any = None) -> CatalogValidationError:
    with pytest.raises(CatalogValidationError) as caught:
        validate_surface_ir_catalog(
            _ir(node),
            base_catalog_manifest(),
            _declarations() if declarations is None else declarations,
        )
    return caught.value


def test_an_undeclared_host_component_is_unknown() -> None:
    error = _rejection(_node(), declarations=[])
    assert error.code == "unknown_component"
    assert "not declared" in str(error)


@pytest.mark.parametrize(
    ("node", "path", "message"),
    [
        (_node(component="host:acme.other"), "/component", "not declared"),
        (_node(props={"title": "Tea set", "price": 129, "joined": 3}), "/props", "target"),
        (
            _node(props={"title": "x", "price": -1, "joined": 3, "target": 5}),
            "/props/price",
            "minimum",
        ),
        (
            _node(props={"title": "x", "price": 1, "joined": 3, "target": 5, "script": "x"}),
            "/props",
            "Additional properties",
        ),
        (
            _node(props={"title": {"path": "/sku/missing"}, "price": 1, "joined": 3, "target": 5}),
            "/props/title",
            "not in the data model",
        ),
        (
            _node(actions={"order.delete": {"event": {"name": "order.delete"}}}),
            "/actions/order.delete",
            "does not declare",
        ),
        (
            _node(actions={"group_buy.join": {"event": {"name": "order.delete"}}}),
            "/actions/group_buy.join",
            "must fire",
        ),
        (
            _node(actions={"group_buy.join": {"functionCall": {"call": "openUrl"}}}),
            "/actions/group_buy.join",
            "must fire",
        ),
        (
            _node(fallback={"strategy": "replace_with_text", "text": "Model text"}),
            "/fallback",
            "declared fallback_text",
        ),
        (_node(script="alert(1)"), "", "do not take script"),
    ],
)
def test_host_component_nodes_are_checked_against_their_declaration(
    node: dict[str, Any], path: str, message: str
) -> None:
    error = _rejection(node)
    index = len(_ir(node).components) - 1
    assert error.path == f"/components/{index}{path}"
    assert message in str(error)


def _items_node(path: str) -> dict[str, Any]:
    node = _node()
    node["props"] = {**node["props"], "price": {"path": path}}
    return node


def _items_ir(path: str) -> SurfaceIR:
    ir = _ir(_items_node(path))
    ir.data_model["items"] = [10.0, 20.0]
    return ir


def _items_rejection(path: str) -> CatalogValidationError:
    with pytest.raises(CatalogValidationError) as caught:
        validate_surface_ir_catalog(_items_ir(path), base_catalog_manifest(), _declarations())
    return caught.value


def test_a_binding_to_a_missing_data_model_path_is_a_catalog_error() -> None:
    assert "not in the data model" in str(_items_rejection("/nope/price"))


def test_a_binding_with_an_out_of_range_array_index_is_a_catalog_error() -> None:
    assert "not in the data model" in str(_items_rejection("/items/2"))


@pytest.mark.parametrize("path", ["/items/\u00b2", "/items/\u0663", "/items/-1", "/items/01"])
def test_non_rfc6901_array_indexes_are_catalog_errors_not_value_errors(path: str) -> None:
    assert "not in the data model" in str(_items_rejection(path))


@pytest.mark.parametrize("path", ["/items/0", "/items/1"])
def test_valid_array_index_bindings_pass(path: str) -> None:
    validate_surface_ir_catalog(_items_ir(path), base_catalog_manifest(), _declarations())


def test_compile_surface_ir_accepts_a_valid_host_component() -> None:
    artifact = compile_surface_ir(
        _ir(_node()),
        request_id="req-1",
        run_id="run-1",
        artifact_id="art-1",
        source=ArtifactSource(id="littlepress.generation-lite", version="0.1"),
        catalog=base_catalog_manifest(),
        host_components=_declarations(),
    )
    assert "host:acme.sku-group-buy" in artifact.model_dump_json()


def test_props_validation_never_fetches_a_remote_reference(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import socket

    from littlepress_generation.lpml.host_components import host_component_problem

    attempts: list[object] = []

    def refuse(address: object, *args: object, **kwargs: object) -> socket.socket:
        attempts.append(address)
        raise OSError("network disabled in test")

    monkeypatch.setattr(socket, "create_connection", refuse)
    # model_construct skips the contract's subset check, standing in for any future gap in it.
    declaration = _declarations()[0].model_construct(
        **{
            **_declarations()[0].model_dump(),
            "props_schema": {
                "type": "object",
                "properties": {"a": {"$ref": "http://127.0.0.1:9/x.json"}},
            },
        }
    )
    problem = host_component_problem({"id": "x", "props": {"a": 1}}, declaration, {})
    assert attempts == []
    assert problem is not None and problem[0] == "/props"
