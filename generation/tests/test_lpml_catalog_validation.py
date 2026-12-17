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


#: Custom catalog schemas where ``jsonschema`` refuses the value while ``jsonschema-rs`` or
#: JSON key coercion would accept it. Every custom schema stays on Python's validator.
_CUSTOM_CATALOG_CASES: list[tuple[str, dict[str, Any], dict[str, Any]]] = [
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
    (
        "sha256 pattern under not with trailing newline",
        {"type": "object", "properties": {"k": {"type": "string", "not": {"pattern": "^[0-9a-f]{64}$"}}}},
        {"k": "a" * 64 + "\n"},
    ),
    (
        "ECMA \\s matches U+FEFF while Python re \\s does not",
        {"type": "object", "properties": {"k": {"type": "string", "pattern": "^\\s+$"}}},
        {"k": "\ufeff"},
    ),
    (
        "nested $id redirects #/$defs/num away from root $defs",
        {
            "type": "object",
            "$defs": {"num": {"type": "string"}},
            "properties": {
                "k": {
                    "$id": "https://example.com/sub.json",
                    "$defs": {"num": {"type": "string", "pattern": "^\\d+$"}},
                    "not": {"$ref": "#/$defs/num"},
                }
            },
        },
        {"k": "\u0661\u0662"},
    ),
    (
        "in-memory schema with non-string dict key must not be coerced by json.dumps",
        {"type": "object", "properties": {"k": {"enum": [{1: "a"}]}}},
        {"k": {"1": "a"}},
    ),
]


def test_custom_catalog_schemas_stay_on_python_and_refuse_divergent_values() -> None:
    """Custom catalog schemas never use the Rust fast path, and non-JSON schemas bypass JSON caching."""
    from littlepress_generation.lpml import catalog_validation

    for name, schema, props in _CUSTOM_CATALOG_CASES:
        rs, py_validator = catalog_validation._props_validators_for(schema)
        assert rs is None, name
        assert not py_validator.is_valid(props), name


def test_builtin_catalog_rust_allowlist_has_only_safe_constructs() -> None:
    """Every built-in schema approved for Rust must stay free of ECMA/Python divergence constructs."""
    import re

    from littlepress_generation.lpml import catalog_validation

    ecma_looser = re.compile(r"\\[sDWSZzAbBpP1-9u]|\(\?(?!:)|\[\[:|\[\^[^\]]*\\[dwsDWS]")
    safe_negated_patterns = {"^/", "^/data/"}
    negated_keywords = {"not", "oneOf", "if", "then", "else", "contains"}
    forbidden_keywords = {"multipleOf", "$id", "$anchor", "$dynamicRef", "$recursiveRef"}

    catalog = base_catalog_manifest()
    fallback: list[str] = []
    for component in catalog.components:
        rs, _ = catalog_validation._props_validators_for(component.props_schema)
        if rs is None:
            fallback.append(component.name)
            continue
        # Walk the approved built-in schema and verify it has no unsafe constructs.
        stack: list[tuple[Any, bool]] = [(component.props_schema, False)]
        while stack:
            node, negated = stack.pop()
            if isinstance(node, dict):
                assert not (forbidden_keywords & node.keys()), (component.name, node.keys())
                assert "patternProperties" not in node, component.name
                pattern = node.get("pattern")
                if isinstance(pattern, str):
                    if negated:
                        assert pattern in safe_negated_patterns, (component.name, pattern)
                    else:
                        assert not ecma_looser.search(pattern), (component.name, pattern)
                for key, value in node.items():
                    stack.append((value, negated or key in negated_keywords))
            elif isinstance(node, list):
                for item in node:
                    stack.append((item, negated))

    assert sorted(fallback) == ["lp.aegis-block"]


def test_patching_iter_errors_does_not_poison_cached_rust_validator(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Replacing Draft202012Validator.iter_errors bypasses Rust at call time without poisoning cache."""
    from jsonschema import Draft202012Validator

    from littlepress_generation.lpml import catalog_validation

    payload = json.loads(
        (LPML_FIXTURES / "expected/revenue-stat.surface-ir.json").read_text(encoding="utf-8")
    )
    ir = SurfaceIR.model_validate(payload)
    catalog = base_catalog_manifest()

    catalog_validation._compiled_props_validators.cache_clear()
    calls = 0
    original = Draft202012Validator.iter_errors

    def spy(self: Draft202012Validator, instance: Any, *args: Any, **kwargs: Any) -> Any:
        nonlocal calls
        calls += 1
        return original(self, instance, *args, **kwargs)

    with monkeypatch.context() as patch:
        patch.setattr(Draft202012Validator, "iter_errors", spy)
        validate_surface_ir_catalog(ir, catalog)
    assert calls > 0

    # After the patch ends, the cached entry for built-in components still holds its Rust validator.
    text_component = next(c for c in catalog.components if c.name == "lp.text")
    rs, _ = catalog_validation._props_validators_for(text_component.props_schema)
    assert rs is not None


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
