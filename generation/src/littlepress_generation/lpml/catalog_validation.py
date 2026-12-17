"""Compiler-only validation of a SurfaceIR against a selected catalog."""

from __future__ import annotations

from collections.abc import Iterable
from functools import lru_cache
import json
import math
from typing import Any

import jsonschema_rs
from jsonschema import Draft202012Validator

from littlepress_contracts.catalog import base_catalog_manifest
from littlepress_contracts.contracts import CatalogManifest, HostComponentDeclaration, SurfaceIR

from .catalog_bindings import binding_issues
from .catalog_controls import control_errors
from .host_components import declared_host_components, host_component_problem, is_host_component


_COMMON_COMPONENT_PROPERTIES = frozenset(
    {"id", "component", "catalogId", "accessibility", "metadata"}
)

#: ``Draft202012Validator.iter_errors`` as imported. A test that replaces it is asking to see
#: every check, so the Rust fast path stands aside at call time; comparing the identity costs
#: nothing. See ``generation.py``'s fast paths, which guard themselves the same way.
_ORIGINAL_ITER_ERRORS = Draft202012Validator.iter_errors

#: Built-in catalog components whose ``props_schema`` stays on Python's validator.
#: ``lp.aegis-block`` has a ``patternProperties`` key ending in ``$``, where ECMA 262 and Python
#: ``re`` disagree on trailing newlines.
_RUST_EXCLUDED_BUILTIN_COMPONENTS = frozenset({"lp.aegis-block"})


@lru_cache(maxsize=1)
def _builtin_rust_safe_schemas() -> frozenset[str]:
    """Exact serialized ``props_schema`` strings from the built-in catalog approved for Rust.

    Restricting ``jsonschema-rs`` to the fixed, test-verified built-in catalog avoids trying to
    predict every subtle ECMA 262 / JSON Schema divergence on arbitrary custom catalog schemas.
    Custom catalogs still benefit from the cached Python ``Draft202012Validator``.
    """
    return frozenset(
        json.dumps(component.props_schema, separators=(",", ":"), allow_nan=False)
        for component in base_catalog_manifest().components
        if component.name not in _RUST_EXCLUDED_BUILTIN_COMPONENTS
    )


def _is_rust_json_compatible(value: Any) -> bool:
    """Reject Python values that JSON serialization or ``jsonschema-rs`` reads differently.

    A tuple is an array to JSON/Rust but not to Python ``jsonschema``, a non-string dict key gets
    coerced to ``str`` by ``json.dumps`` or handled differently by Rust, and a non-finite float has
    no JSON form.
    """
    stack = [value]
    while stack:
        item = stack.pop()
        t = type(item)
        if t is str or t is int or t is bool or item is None:
            continue
        if t is float:
            if not math.isfinite(item):
                return False
            continue
        if t is dict:
            for k, v in item.items():
                if type(k) is not str:
                    return False
                stack.append(v)
            continue
        if t is list:
            stack.extend(item)
            continue
        return False
    return True


@lru_cache(maxsize=512)
def _compiled_props_validators(
    schema_json: str,
) -> tuple[jsonschema_rs.Validator | None, Draft202012Validator]:
    schema = json.loads(schema_json)
    py_validator = Draft202012Validator(schema)
    rs_validator: jsonschema_rs.Validator | None = None
    if schema_json in _builtin_rust_safe_schemas():
        try:
            rs_validator = jsonschema_rs.Draft202012Validator(schema, validate_formats=False)
        except Exception:
            rs_validator = None
    return rs_validator, py_validator


def _props_validators_for(
    schema: dict[str, Any],
) -> tuple[jsonschema_rs.Validator | None, Draft202012Validator]:
    if not _is_rust_json_compatible(schema):
        return None, Draft202012Validator(schema)
    try:
        # Preserve original key order so Draft202012Validator reports rule failures in the same order.
        key = json.dumps(schema, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError):
        return None, Draft202012Validator(schema)
    return _compiled_props_validators(key)


class CatalogValidationError(ValueError):
    def __init__(self, code: str, path: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.path = path


def validate_surface_ir_host_components(
    ir: SurfaceIR, host_components: Iterable[HostComponentDeclaration] | None
) -> None:
    """Check every ``host:`` node against the request's declarations.

    It needs no catalog: the Widget compiler runs it on its own, and the catalog pass of
    ``validate_surface_ir_catalog`` runs it too.
    """
    hosted = declared_host_components(host_components)
    for index, component in enumerate(ir.components):
        component_name = component.get("component")
        if not (isinstance(component_name, str) and is_host_component(component_name)):
            continue
        declaration = hosted.get(component_name)
        if declaration is None:
            raise CatalogValidationError(
                "unknown_component",
                f"/components/{index}/component",
                f"Host component {component_name!r} is not declared by this request.",
            )
        problem = host_component_problem(component, declaration, ir.data_model)
        if problem is not None:
            raise CatalogValidationError(
                "invalid_component_props", f"/components/{index}{problem[0]}", problem[1]
            )


def validate_surface_ir_catalog(
    ir: SurfaceIR,
    catalog: CatalogManifest,
    host_components: Iterable[HostComponentDeclaration] | None = None,
) -> None:
    """Check catalog identity, component names, typed props and item-relative paths.

    ``host_components`` are the request's declared Host components: a ``host:`` node must
    name one of them and match its declared props, actions and fallback.
    """
    if ir.catalog != catalog.catalog:
        raise CatalogValidationError(
            "catalog_mismatch",
            "/catalog",
            "SurfaceIR catalog id and version must match the selected catalog manifest.",
        )
    for issue in binding_issues(ir, catalog):
        raise CatalogValidationError(issue.code, issue.path, issue.message)
    # Imported here: `calculation` reads data through `pointers`, which imports `surface`,
    # which imports this module. A module-level import would close that cycle.
    from .calculation import calculation_issue

    calculation = calculation_issue(ir.components, ir.data_model, ir.renderer_hints)
    if calculation is not None:
        raise CatalogValidationError(calculation.code, calculation.path, calculation.message)
    definitions = {component.name: component for component in catalog.components}
    validate_surface_ir_host_components(ir, host_components)
    validators_by_name: dict[str, tuple[jsonschema_rs.Validator | None, Draft202012Validator]] = {}
    for index, component in enumerate(ir.components):
        component_name = component.get("component")
        if isinstance(component_name, str) and is_host_component(component_name):
            continue
        definition = definitions.get(component_name) if isinstance(component_name, str) else None
        if not isinstance(component_name, str) or definition is None:
            raise CatalogValidationError(
                "unknown_component",
                f"/components/{index}/component",
                f"Component {component_name!r} is not present in catalog {catalog.catalog.id!r}.",
            )
        props: dict[str, Any] = {
            key: value
            for key, value in component.items()
            if key not in _COMMON_COMPONENT_PROPERTIES
        }
        validators = validators_by_name.get(component_name)
        if validators is None:
            validators = _props_validators_for(definition.props_schema)
            validators_by_name[component_name] = validators
        rs_validator, py_validator = validators
        if (
            rs_validator is not None
            and Draft202012Validator.iter_errors is _ORIGINAL_ITER_ERRORS
            and _is_rust_json_compatible(props)
        ):
            try:
                if rs_validator.is_valid(props):
                    continue
            except Exception:
                pass
        errors = sorted(
            py_validator.iter_errors(props),
            key=lambda error: list(error.absolute_path),
        )
        if errors:
            first = errors[0]
            suffix = "/".join(str(part) for part in first.absolute_path)
            path = f"/components/{index}"
            if suffix:
                path = f"{path}/{suffix}"
            raise CatalogValidationError(
                "invalid_component_props",
                path,
                f"Component {component_name!r} has invalid props: {first.message}",
            )
    for path, message in control_errors(ir.components, ir.data_model):
        raise CatalogValidationError("invalid_component_props", path, message)


__all__ = ["CatalogValidationError", "validate_surface_ir_catalog"]
