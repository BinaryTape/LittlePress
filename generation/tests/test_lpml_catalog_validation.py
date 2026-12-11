from __future__ import annotations

import json
from pathlib import Path

import pytest

from littlepress_contracts.catalog import BASE_CATALOG_ID, base_catalog_manifest
from littlepress_contracts.contracts import SurfaceIR
from littlepress_generation.lpml.catalog_validation import (
    CatalogValidationError,
    validate_surface_ir_catalog,
)


FOUNDATION_ROOT = Path(__file__).resolve().parents[2] / "ui-foundation/surface"
LPML_FIXTURES = Path(__file__).parent / "fixtures/lpml"
TEMPLATE_BINDING_CASES = FOUNDATION_ROOT / "contracts/catalog/template-binding-cases.json"
CONTROL_RULE_CASES = FOUNDATION_ROOT / "contracts/catalog/control-rule-cases.json"


def test_catalog_validation_rejects_unknown_props() -> None:
    payload = json.loads(
        (
            LPML_FIXTURES
            / "expected/revenue-stat.surface-ir.json"
        ).read_text(encoding="utf-8")
    )
    payload["components"][2]["script"] = "alert(1)"
    ir = SurfaceIR.model_validate(payload)

    with pytest.raises(CatalogValidationError) as caught:
        validate_surface_ir_catalog(ir, base_catalog_manifest())

    assert caught.value.code == "invalid_component_props"
    assert caught.value.path == "/components/2"


def test_catalog_validation_rejects_malformed_date_bound() -> None:
    payload = json.loads(
        (LPML_FIXTURES / "expected/form-controls.surface-ir.json").read_text(
            encoding="utf-8"
        )
    )
    field = next(component for component in payload["components"] if component.get("inputType") == "date")
    field["min"] = "2026-02-30"
    ir = SurfaceIR.model_validate(payload)

    with pytest.raises(CatalogValidationError, match="canonical date"):
        validate_surface_ir_catalog(ir, base_catalog_manifest())


def test_item_relative_binding_paths_match_the_shared_corpus() -> None:
    """The same file the TypeScript twin runs, asserted down to the message."""
    corpus = json.loads(TEMPLATE_BINDING_CASES.read_text(encoding="utf-8"))
    catalog = base_catalog_manifest()
    assert len(corpus["cases"]) >= 15

    for case in corpus["cases"]:
        ir = SurfaceIR.model_validate(case["surface_ir"])
        if case["valid"]:
            validate_surface_ir_catalog(ir, catalog)
            continue
        with pytest.raises(CatalogValidationError) as caught:
            validate_surface_ir_catalog(ir, catalog)
        assert caught.value.code == case["error"]["code"], case["id"]
        assert caught.value.path == case["error"]["path"], case["id"]
        if "message" in case["error"]:
            assert str(caught.value) == case["error"]["message"], case["id"]


def test_control_rules_accept_and_refuse_the_shared_cases() -> None:
    """The same file the TypeScript twin runs (contracts/test/conformance.test.mjs).

    The two agree on the decision and the component at fault. What a refusal carries is each
    language's own and recorded in the file: this side raises ``invalid_component_props``, the
    TypeScript package returns a path and a message without a code. The path below the component
    and the wording are not compared.
    """
    corpus = json.loads(CONTROL_RULE_CASES.read_text(encoding="utf-8"))
    catalog = base_catalog_manifest()
    assert len(corpus["cases"]) >= 45

    for case in corpus["cases"]:
        ir = SurfaceIR.model_validate(case["surface_ir"])
        if case["valid"]:
            validate_surface_ir_catalog(ir, catalog)
            continue
        with pytest.raises(CatalogValidationError) as caught:
            validate_surface_ir_catalog(ir, catalog)
        assert caught.value.code == case["error"]["reports"]["python"]["code"], case["id"]
        if "component" in case["error"]:
            component = f"/components/{case['error']['component']}"
            path = caught.value.path
            assert path == component or path.startswith(f"{component}/"), f"{case['id']}: {path}"


def _stack(component_id: str, children: object, **extra: object) -> dict[str, object]:
    base: dict[str, object] = {
        "id": component_id,
        "component": "lp.stack",
        "axis": "vertical",
        "gap": "sm",
        "align": "stretch",
        "justify": "start",
        "wrap": False,
        "children": children,
    }
    base.update(extra)
    return base


def test_nested_templates_stop_at_the_expansion_budget() -> None:
    """Rows come from model-supplied data and nested templates multiply."""
    groups = [{"entries": [{"title": f"{outer}-{inner}"} for inner in range(160)]} for outer in range(160)]
    ir = SurfaceIR.model_validate(
        {
            "contract_version": "1.0",
            "surface_id": "surface.budget",
            "catalog": {"id": BASE_CATALOG_ID, "version": "0.1"},
            "renderer_hints": {},
            "components": [
                _stack("root", ["outer"]),
                _stack("outer", {"componentId": "group", "path": "/data/groups"}),
                _stack("group", ["inner"]),
                _stack("inner", {"componentId": "entry", "path": "entries"}),
                {"id": "entry", "component": "lp.text", "role": "body", "text": {"path": "title"}},
            ],
            "data_model": {"data": {"groups": groups}, "runtimeState": {"widgetState": "success"}},
            "authoring": {"id": "littlepress.widget-lpml", "version": "0.1"},
        }
    )

    with pytest.raises(CatalogValidationError) as caught:
        validate_surface_ir_catalog(ir, base_catalog_manifest())

    assert caught.value.code == "template_expansion_limit"
    assert caught.value.path == "/components"


def test_cached_catalog_validator_rejects_python_tuples_that_rust_accepts() -> None:
    """Tuples are not JSON arrays in Python jsonschema and must not pass the Rust fast path."""
    payload = json.loads(
        (LPML_FIXTURES / "expected/revenue-stat.surface-ir.json").read_text(encoding="utf-8")
    )
    ir = SurfaceIR.model_validate(payload)
    # Bypass Pydantic by mutating a component's children list into a tuple.
    ir.components[0]["children"] = tuple(ir.components[0]["children"])

    with pytest.raises(CatalogValidationError) as caught:
        validate_surface_ir_catalog(ir, base_catalog_manifest())

    assert caught.value.code == "invalid_component_props"
    assert caught.value.path == "/components/0/children"
