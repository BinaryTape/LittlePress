from __future__ import annotations

import json
from pathlib import Path
from typing import Any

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


#: Each case is a props schema and a props object that ``jsonschema`` refuses while
#: ``jsonschema-rs`` accepts it, so the Rust fast path must refuse the schema instead of the value.
_ENGINE_DIVERGENCES: list[tuple[str, dict[str, Any], dict[str, Any]]] = [
    (
        "dollar does not match before a trailing newline as a patternProperties key",
        {"type": "object", "patternProperties": {"^x$": {"type": "string"}}},
        {"x\n": 1},
    ),
    (
        "ascii digit class as a patternProperties key",
        {"type": "object", "patternProperties": {"^\\d+$": {"type": "string"}}},
        {"\u0663": 1},
    ),
    (
        "negated class excluding a shorthand",
        {"type": "object", "properties": {"k": {"type": "string", "pattern": "^[^\\d]$"}}},
        {"k": "\u0663"},
    ),
    (
        "pattern under not",
        {"type": "object", "properties": {"k": {"not": {"pattern": "^abc$"}}}},
        {"k": "abc\n"},
    ),
    (
        "not $ref to $defs entry with pattern",
        {
            "type": "object",
            "$defs": {"bad": {"pattern": "^bad$"}},
            "properties": {"k": {"not": {"$ref": "#/$defs/bad"}}},
        },
        {"k": "bad\n"},
    ),
    (
        "oneOf $ref to $defs entry with unicode digit pattern",
        {
            "type": "object",
            "$defs": {"digits": {"type": "string", "pattern": "^\\d+$"}},
            "properties": {"k": {"oneOf": [{"$ref": "#/$defs/digits"}, {"type": "string"}]}},
        },
        {"k": "\u0663"},
    ),
    (
        "contains with maxContains and pattern",
        {
            "type": "object",
            "properties": {
                "k": {"type": "array", "contains": {"pattern": "^x$"}, "maxContains": 1}
            },
        },
        {"k": ["x", "x\n"]},
    ),
    (
        "multipleOf 0.1 floating-point remainder",
        {"type": "object", "properties": {"k": {"type": "number", "multipleOf": 0.1}}},
        {"k": 0.3},
    ),
    (
        "multipleOf 0.01 floating-point remainder",
        {"type": "object", "properties": {"k": {"type": "number", "multipleOf": 0.01}}},
        {"k": 1.15},
    ),
    (
        "negated class with escaped closing bracket before shorthand",
        {"type": "object", "properties": {"k": {"type": "string", "pattern": "^[^\\]\\d]+$"}}},
        {"k": "\u0661"},
    ),
    (
        "negated class with leading closing bracket before shorthand",
        {"type": "object", "properties": {"k": {"type": "string", "pattern": "^[^]\\d]+$"}}},
        {"k": "\u0661"},
    ),
]


def test_the_rust_fast_path_refuses_schemas_the_two_engines_can_read_differently() -> None:
    """Every regex whose ECMA 262 reading can be looser falls back to Python's validator.

    ``jsonschema-rs`` compiles ECMA 262, so ``$`` does not match before a trailing newline and
    ``\\d``/``[^\\d]`` cover only ASCII digits. In a ``patternProperties`` key or a
    ``propertyNames`` a NON-match satisfies the schema, so those would make the Rust check more
    permissive than ``jsonschema`` — a silent accept at the model-output trust boundary.
    """
    from littlepress_generation.lpml import catalog_validation

    for name, schema, props in _ENGINE_DIVERGENCES:
        assert not catalog_validation._schema_safe_for_rust_regex(schema), name
        rs, py_validator = catalog_validation._props_validators_for(schema)
        assert rs is None, name
        assert not py_validator.is_valid(props), name


def test_a_required_pattern_may_be_at_least_as_strict_in_ecma() -> None:
    """A ``pattern`` whose match is required keeps the fast path when ECMA can only be stricter."""
    from littlepress_generation.lpml import catalog_validation

    for safe in (
        {"properties": {"k": {"pattern": "^[0-9a-f]{64}$"}}},
        {"properties": {"k": {"pattern": "^/data/"}}},
        {"properties": {"k": {"pattern": "^[A-Za-z0-9._-]{1,32}$"}}},
        {"properties": {"k": {"pattern": "^(?:f |M -?\\d+(?:\\.\\d+)?)$"}}},
    ):
        assert catalog_validation._schema_safe_for_rust_regex(safe), safe


def test_a_property_names_pattern_keeps_the_fast_path() -> None:
    """A ``propertyNames`` non-match makes the instance invalid, so ECMA being narrower is safe."""
    from littlepress_generation.lpml import catalog_validation

    schema = {"type": "object", "propertyNames": {"type": "string", "pattern": "^[a-z]+$"}}
    assert catalog_validation._schema_safe_for_rust_regex(schema)
    rs, py_validator = catalog_validation._props_validators_for(schema)
    assert rs is not None
    assert rs.is_valid({"A": 1}) == py_validator.is_valid({"A": 1}) is False


def test_the_catalog_keeps_the_rust_fast_path_for_almost_every_component() -> None:
    """The pin is reviewed: only patterns whose two readings differ give up the fast path."""
    from littlepress_generation.lpml import catalog_validation

    catalog = base_catalog_manifest()
    fallback = sorted(
        component.name
        for component in catalog.components
        if not catalog_validation._schema_safe_for_rust_regex(component.props_schema)
    )
    # The one ``patternProperties`` key in the catalog relies on ECMA's narrower ``$``, so the
    # component that owns it must not be trusted to the Rust engine until it is proven.
    assert fallback == ["lp.aegis-block"]


def test_proven_equivalent_patterns_agree_in_both_engines() -> None:
    """The allowlist is a claim about two engines; hold it to an adversarial corpus here."""
    import jsonschema
    import jsonschema_rs

    from littlepress_generation.lpml import catalog_validation

    corpus = [
        "", "a", "A", "abc", "ABC_9", "/data/x", "/data/", "#/data/x", "/x",
        "abc\n", "a\n", "x\n", "\n", "\r", "abc\r", "abc\r\n", "\u0663", "\u0663a",
        "abc\u0663", "\u212a", "\ufeffabc", "0" * 63, "0" * 64, "a" * 160, "a" * 2000,
        "_", "9abc", "-abc", ".", "a.b", "a b", "a|b", "f M 1 2", "\x00", "\x1c",
        "f M -1.5 2", "g abc-def.0 1 2 -3", "f M 1 2|g a-b.1 1 2",
    ]
    assert catalog_validation._PROVEN_EQUIVALENT_PATTERNS
    for pattern in catalog_validation._PROVEN_EQUIVALENT_PATTERNS:
        wrapper = {"type": "string", "pattern": pattern}
        python_validator = jsonschema.Draft202012Validator(wrapper)
        rust_validator = jsonschema_rs.Draft202012Validator(wrapper, validate_formats=False)
        for value in corpus:
            assert rust_validator.is_valid(value) == python_validator.is_valid(value), (
                pattern,
                value,
            )


def test_a_non_finite_float_never_reaches_the_rust_engine() -> None:
    """NaN has no JSON form; Rust would read it as something else."""
    from littlepress_generation.lpml import catalog_validation

    assert not catalog_validation._is_rust_json_compatible({"v": float("nan")})
    assert not catalog_validation._is_rust_json_compatible({"v": [float("inf")]})
    assert catalog_validation._is_rust_json_compatible({"v": 1.5})


def test_cached_props_validator_preserves_schema_key_order_for_first_error() -> None:
    """Cached validators must preserve original schema key order when multiple rules fail."""
    from littlepress_generation.lpml import catalog_validation

    required_first = {
        "type": "object",
        "properties": {"b": {"type": "string"}},
        "required": ["b"],
        "additionalProperties": False,
    }
    additional_first = {
        "type": "object",
        "properties": {"b": {"type": "string"}},
        "additionalProperties": False,
        "required": ["b"],
    }
    _, v1 = catalog_validation._props_validators_for(required_first)
    _, v2 = catalog_validation._props_validators_for(additional_first)
    assert next(v1.iter_errors({"q": 1})).validator == "required"
    assert next(v2.iter_errors({"q": 1})).validator == "additionalProperties"
