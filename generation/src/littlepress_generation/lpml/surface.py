"""Materialize a validated SurfaceIR as one pinned A2UI artifact."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from pydantic import ValidationError

from littlepress_contracts.contracts import (
    CONTRACT_VERSION,
    ArtifactSource,
    CatalogManifest,
    HostComponentDeclaration,
    SurfaceArtifact,
    SurfaceIR,
    pinned_protocol_descriptor,
)
from littlepress_contracts.contracts.a2ui import A2UI_PROTOCOL_VERSION
from .catalog_validation import (
    CatalogValidationError,
    validate_surface_ir_catalog,
    validate_surface_ir_host_components,
)


class FoundationCompileError(ValueError):
    def __init__(self, code: str, path: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.path = path


def compile_surface_ir(
    ir: SurfaceIR | Mapping[str, Any],
    *,
    request_id: str,
    run_id: str,
    artifact_id: str,
    source: ArtifactSource,
    revision: int = 0,
    catalog: CatalogManifest | None = None,
    host_components: list[HostComponentDeclaration] | None = None,
) -> SurfaceArtifact:
    try:
        validated_ir = ir if isinstance(ir, SurfaceIR) else SurfaceIR.model_validate(ir)
    except ValidationError as exc:
        path, error_message = _first_validation_issue(exc)
        raise FoundationCompileError("invalid_surface_ir", path, error_message) from exc

    try:
        if catalog is not None:
            validate_surface_ir_catalog(validated_ir, catalog, host_components)
        elif host_components:
            validate_surface_ir_host_components(validated_ir, host_components)
    except CatalogValidationError as exc:
        raise FoundationCompileError(exc.code, exc.path, str(exc)) from exc

    envelope_message: dict[str, Any] = {
        "version": A2UI_PROTOCOL_VERSION,
        "createSurface": {
            "surfaceId": validated_ir.surface_id,
            "catalogId": validated_ir.catalog.id,
            "sendDataModel": True,
            "metadata": {"extensions": {"littlepress": validated_ir.renderer_hints}},
            "components": validated_ir.components,
            "dataModel": validated_ir.data_model,
        },
    }
    try:
        return SurfaceArtifact(
            contract_version=CONTRACT_VERSION,
            artifact_id=artifact_id,
            request_id=request_id,
            run_id=run_id,
            surface_id=validated_ir.surface_id,
            revision=revision,
            protocol=pinned_protocol_descriptor(),
            catalog=validated_ir.catalog,
            messages=[envelope_message],
            source=source,
            authoring=validated_ir.authoring,
        )
    except ValidationError as exc:
        path, error_message = _first_validation_issue(exc)
        raise FoundationCompileError("invalid_artifact", path, error_message) from exc


def _first_validation_issue(exc: ValidationError) -> tuple[str, str]:
    issue = exc.errors(include_url=False)[0]
    path = "/".join(str(part) for part in issue["loc"]) or "<root>"
    return path, str(issue["msg"])


__all__ = ["FoundationCompileError", "compile_surface_ir"]
