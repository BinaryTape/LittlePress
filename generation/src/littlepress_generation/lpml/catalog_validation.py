"""Compiler-only validation of a SurfaceIR against a selected catalog."""

from __future__ import annotations

from typing import Any

from jsonschema import Draft202012Validator

from littlepress_foundation.contracts import CatalogManifest, SurfaceIR

from .catalog_bindings import binding_issues
from .catalog_controls import control_errors


_COMMON_COMPONENT_PROPERTIES = frozenset(
    {"id", "component", "catalogId", "accessibility", "metadata"}
)


class CatalogValidationError(ValueError):
    def __init__(self, code: str, path: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.path = path


def validate_surface_ir_catalog(ir: SurfaceIR, catalog: CatalogManifest) -> None:
    """Check catalog identity, component names, typed props and item-relative paths."""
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
    for index, component in enumerate(ir.components):
        component_name = component.get("component")
        definition = definitions.get(component_name) if isinstance(component_name, str) else None
        if definition is None:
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
        errors = sorted(
            Draft202012Validator(definition.props_schema).iter_errors(props),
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
