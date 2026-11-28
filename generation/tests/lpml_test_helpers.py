"""Test-only composition of the low-level LPML compiler stages.

Production code calls the stages it owns directly.  The older Foundation test
corpus still expects the former convenience wrapper, so tests keep that
composition here without restoring it as a package API.
"""

from __future__ import annotations

from typing import Any

from littlepress_foundation.catalog import base_catalog_manifest
from littlepress_foundation.contracts import (
    CONTRACT_VERSION,
    AuthoringDocument,
    AuthoringNode,
    CatalogManifest,
    GenerateRequest,
    SurfaceIR,
    json_byte_size,
)
from littlepress_generation.lpml.authoring import AuthoringCompileError, compile_widget_components
from littlepress_generation.lpml.calculation import (
    calculation_reference,
    requires_local_calculation_capability,
)
from littlepress_generation.lpml.catalog_validation import (
    CatalogValidationError,
    validate_surface_ir_catalog,
)
from littlepress_generation.lpml.normalize import LayoutAdjustment, normalize_authoring_document
from littlepress_generation.lpml.parser import WIDGET_LPML_FORMAT
from littlepress_generation.lpml.projection import project_widget_data
from littlepress_generation.lpml.slips import read_bare_pointers


def compile_authoring_document(
    document: AuthoringDocument,
    request: GenerateRequest,
    *,
    catalog: CatalogManifest | None = None,
    adjustments: list[LayoutAdjustment] | None = None,
) -> SurfaceIR:
    selected_catalog = catalog or base_catalog_manifest()
    if document.format != WIDGET_LPML_FORMAT:
        raise AuthoringCompileError(
            "unsupported_authoring_format",
            "/format",
            f"Unsupported authoring format {document.format.id!r} {document.format.version!r}.",
        )
    if request.render_target.catalog != selected_catalog.catalog:
        raise AuthoringCompileError(
            "unsupported_catalog",
            "/render_target/catalog",
            "Lite generation only compiles against the selected base catalog id and version.",
        )
    if document.root.tag != "ui-surface":
        raise AuthoringCompileError("invalid_root", "/root/tag", "Expected a ui-surface root.")
    declared_state = document.root.attributes.get("state")
    if declared_state is not None and declared_state != request.state:
        raise AuthoringCompileError(
            "state_mismatch",
            "/root/attributes/state",
            "The authoring state must match the generation request state.",
        )

    document = AuthoringDocument(
        format=document.format,
        root=read_bare_pointers(document.root, request.data, strict_tools=True),
    )
    pending = [document.root]
    while pending:
        node = pending.pop()
        value = node.attributes.get("value", "").strip()
        if node.tag == "ui-stat" and not (
            value.startswith("{$") and value.endswith("}")
            or calculation_reference(value) is not None
        ):
            raise AuthoringCompileError(
                "unbound_kpi_value",
                "/root/ui-stat",
                "KPI values must be bound to JSON data; use text for an answer-only card.",
            )
        pending.extend(node.children)
    document, applied = normalize_authoring_document(document)
    if adjustments is not None:
        adjustments.extend(applied)
    origins: dict[str, AuthoringNode] = {}
    components = compile_widget_components(
        document,
        data=request.data,
        actions=request.actions,
        icon_names=_catalog_icon_names(selected_catalog),
        component_origins=origins,
        capabilities=request.render_target.capabilities,
    )
    projection = project_widget_data(
        request.data, components, request.actions, component_origins=origins
    )
    renderer_hints: dict[str, Any] = {
        "footprint": request.footprint,
        "frame": request.chrome.frame,
        "sectionDividers": request.chrome.section_dividers,
        "itemDividers": request.chrome.item_dividers,
        "locale": request.locale,
        "widgetState": request.state,
    }
    recipe = document.root.attributes.get("recipe")
    if recipe:
        renderer_hints["recipe"] = recipe
    if requires_local_calculation_capability(document.root):
        renderer_hints["requiredCapabilities"] = ["local-calculation-v1"]
    ir = SurfaceIR(
        contract_version=CONTRACT_VERSION,
        surface_id=f"surface.{request.request_id}",
        catalog=selected_catalog.catalog,
        renderer_hints=renderer_hints,
        components=projection.components,
        data_model={
            "data": projection.data,
            "runtimeState": {"widgetState": request.state},
        },
        authoring=document.format,
    )
    if json_byte_size(ir.data_model) > 64 * 1024:
        raise AuthoringCompileError(
            "runtime_data_size", "/data_model", "Projected runtime data exceeds 64 KiB."
        )
    try:
        validate_surface_ir_catalog(ir, selected_catalog)
    except CatalogValidationError as exc:
        raise AuthoringCompileError(exc.code, exc.path, str(exc)) from exc
    return ir


def _catalog_icon_names(catalog: CatalogManifest) -> frozenset[str]:
    icon = next((item for item in catalog.components if item.name == "lp.icon"), None)
    if icon is None:
        return frozenset()
    properties = icon.props_schema.get("properties")
    name_schema = properties.get("name") if isinstance(properties, dict) else None
    names = name_schema.get("enum") if isinstance(name_schema, dict) else None
    return frozenset(name for name in names or [] if isinstance(name, str))
