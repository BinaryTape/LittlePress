"""Compiler-only validation of a SurfaceIR against a selected catalog."""

from __future__ import annotations

from collections.abc import Iterable
from functools import lru_cache
import json
import math
import re
from typing import Any

import jsonschema_rs
from jsonschema import Draft202012Validator

from littlepress_contracts.contracts import CatalogManifest, HostComponentDeclaration, SurfaceIR

from .catalog_bindings import binding_issues
from .catalog_controls import control_errors
from .host_components import declared_host_components, host_component_problem, is_host_component


_COMMON_COMPONENT_PROPERTIES = frozenset(
    {"id", "component", "catalogId", "accessibility", "metadata"}
)

#: Escapes and constructs whose ECMA 262 reading (what ``jsonschema-rs`` compiles) is BROADER
#: than Python ``re`` (what ``jsonschema`` compiles), or otherwise not comparable at all.
#:
#: A match being required can only get harder when ECMA is narrower, so ``\d``/``\w``/``\s`` and
#: ``$`` are fine in a ``pattern``, and so is the non-capturing group ``(?:…)`` both engines read
#: the same. These are not: ``\D``/``\W``/``\S`` are ASCII-only in ECMA and so match MORE,
#: ``\p{…}``/``\P{…}`` and POSIX classes ``[[:alpha:]]`` mean entirely different things to the
#: two engines, ``\b``/``\B``/``\A``/``\Z``/``\z`` and every other ``(?…)`` (lookaround, inline
#: flags, atomic groups) and a backreference ``\1``-``\9`` are read differently, and ``\u`` is
#: not an escape Python ``re`` understands.
_ECMA_LOOSER = re.compile(r"\\[DWSZzAbBpP1-9u]|\(\?(?!:)|\[\[:")

#: A negated class that excludes a shorthand: ``[^\d]`` removes every Unicode digit in Python
#: but only ASCII digits in ECMA, so ECMA matches MORE. ``[^abc]``, with no shorthand inside,
#: reads the same in both engines and is not matched here.
_NEGATED_CLASS_WITH_SHORTHAND = re.compile(r"\[\^[^\]]*\\[dwsDWS]")

#: Patterns proven, by ``test_proven_equivalent_patterns_agree_in_both_engines``, to give the same
#: verdict in both engines on an adversarial corpus. One of these is required wherever a NON-match
#: satisfies the schema — a ``patternProperties`` key, or a ``pattern`` below ``not``/``oneOf`` /
#: ``if``/``then``/``else`` — because there ECMA being narrower would make the check more
#: permissive. The catalog's only key pattern (``^[A-Za-z][A-Za-z0-9_]{0,63}$``) is not here:
#: ECMA's ``$`` does not match before a trailing newline, so ``lp.aegis-block`` takes the Python path.
_PROVEN_EQUIVALENT_PATTERNS: frozenset[str] = frozenset(
    {
        "^/",
        "^/data/",
        "^[0-9a-f]{64}$",
        (
            "^(?:f(?: [ML] -?\\d+(?:\\.\\d+)? -?\\d+(?:\\.\\d+)?| C(?: -?\\d+(?:\\.\\d+)?){6}| Z)+"
            "|g [A-Za-z0-9]+-[A-Za-z]+\\.[0-9a-f]{1,6} -?\\d+(?:\\.\\d+)? -?\\d+(?:\\.\\d+)?"
            "(?: -?\\d+(?:\\.\\d+)?)?)(?:\\|(?:f(?: [ML] -?\\d+(?:\\.\\d+)? -?\\d+(?:\\.\\d+)?"
            "| C(?: -?\\d+(?:\\.\\d+)?){6}| Z)+|g [A-Za-z0-9]+-[A-Za-z]+\\.[0-9a-f]{1,6} "
            "-?\\d+(?:\\.\\d+)? -?\\d+(?:\\.\\d+)?(?: -?\\d+(?:\\.\\d+)?)?))*$"
        ),
    }
)

#: A ``pattern`` below one of these keywords can make the instance valid when it does NOT match,
#: so only a pattern the two engines read identically may decide it there.
_NEGATED_POSITION_KEYWORDS = frozenset({"not", "oneOf", "if", "then", "else"})


def _positive_pattern_is_safe(pattern: str) -> bool:
    """Whether a required match under ECMA 262 can only be harder than under Python ``re``."""
    return not _ECMA_LOOSER.search(pattern) and not _NEGATED_CLASS_WITH_SHORTHAND.search(pattern)


def _schema_safe_for_rust_regex(schema: Any) -> bool:
    """Whether every regular expression in ``schema`` is safe for ``jsonschema-rs`` to decide.

    Python's validator is the authority for anything refused here.

    - A ``pattern`` whose match is *required* may be one ECMA can only read more narrowly than
      Python (``\\d``/``\\w``/``\\s``/``$``), because that can only reject more.
    - A ``pattern`` below ``not``/``oneOf``/``if``/``then``/``else``, and every
      ``patternProperties`` key, is instead where a NON-match satisfies the schema, so it has to
      be *identical* in both engines (``_PROVEN_EQUIVALENT_PATTERNS``).
    - A ``propertyNames`` schema needs no extra rule: there a non-match makes the instance
      invalid, so an ECMA reading that is narrower is stricter.
    """
    stack: list[tuple[Any, bool]] = [(schema, False)]
    while stack:
        node, negated = stack.pop()
        if isinstance(node, dict):
            pattern = node.get("pattern")
            if isinstance(pattern, str):
                if negated:
                    if pattern not in _PROVEN_EQUIVALENT_PATTERNS:
                        return False
                elif not _positive_pattern_is_safe(pattern):
                    return False
            pat_props = node.get("patternProperties")
            if isinstance(pat_props, dict):
                for key in pat_props:
                    if isinstance(key, str) and key not in _PROVEN_EQUIVALENT_PATTERNS:
                        return False
            for keyword, value in node.items():
                stack.append((value, negated or keyword in _NEGATED_POSITION_KEYWORDS))
        elif isinstance(node, list):
            for item in node:
                stack.append((item, negated))
    return True


def _is_rust_json_compatible(value: Any) -> bool:
    """Reject Python values ``jsonschema-rs`` reads differently from ``jsonschema``.

    A tuple is an array to Rust but not to Python, a non-string key raises only for the Rust
    keywords that inspect keys, and a non-finite float has no JSON form.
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
    canonical_schema_json: str,
) -> tuple[jsonschema_rs.Validator | None, Draft202012Validator]:
    schema = json.loads(canonical_schema_json)
    py_validator = Draft202012Validator(schema)
    rs_validator: jsonschema_rs.Validator | None = None
    if _schema_safe_for_rust_regex(schema):
        try:
            rs_validator = jsonschema_rs.Draft202012Validator(schema, validate_formats=False)
        except Exception:
            rs_validator = None
    return rs_validator, py_validator


def _props_validators_for(
    schema: dict[str, Any],
) -> tuple[jsonschema_rs.Validator | None, Draft202012Validator]:
    try:
        key = json.dumps(schema, sort_keys=True, separators=(",", ":"), allow_nan=False)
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
        if rs_validator is not None and _is_rust_json_compatible(props):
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
